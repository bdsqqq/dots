/*
 * quickshell-wake: overlays/WakeGate.qml's helper. it holds logind's delay
 * lock so the shell can go black before a suspend, keeps the buttons and the
 * touchscreen to itself while the gate asks, and names what woke the device.
 * awake, it is blocked on the bus with no input device open. its grabs, its
 * lock and its place on the bus all die with the process.
 *
 * stdin, a word per line. stdin closing means the shell is gone.
 *   covered  the screen is black: let the suspend go on
 *   release  let go of every device
 *   dark     the screens go off: keep touches, listen to the rest
 * stdout, a line each:
 *   ready               the lock is held
 *   sleep               a suspend is starting, the devices are grabbed
 *   woke <cause> <ac>   power | key | touch | other, and external power 1 | 0
 *   press <code>|touch  a button went down, or a tap in the middle ended
 *   power               the power button went down
 *   touched             dark: the last finger left the panel
 *   lit                 dark: something niri lights the screens for
 * exit 0: the shell went, or stopped answering. 1: the lock or bus was lost.
 */
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/input.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <systemd/sd-bus.h>
#include <systemd/sd-event.h>
#include <unistd.h>

#define LOGIN "org.freedesktop.login1"
#define SEC 1000000ULL
#define COVER_USEC (3 * SEC / 2) /* logind itself waits 5 s */
#define ASLEEP_USEC (60 * SEC)
#define ANSWER_USEC (15 * SEC) /* a gate lasts 5 s (wake.ts) */
#define LIFT_USEC (1 * SEC)
#define TAP_USEC 800000LL
#define MAX_DEVICES 64
#define BITS(n) (((n) + 8 * sizeof(long) - 1) / (8 * sizeof(long)))
#define HAS(a, b) (((a)[(b) / (8 * sizeof(long))] >> ((b) % (8 * sizeof(long)))) & 1)

enum class { KEYS, POWER, TOUCH, MOUSE };
struct device {
  int fd;
  enum class class;
  bool grabbed;
  char wake[PATH_MAX]; /* the nearest parent that can wake the system, or "" */
  unsigned long long count;
  sd_event_source *source;
  struct input_absinfo x, y;
  int fingers;
  bool down, one;
  long long since;
};

static struct device devices[MAX_DEVICES];
static int used, lock = -1;
static enum { AWAKE, ASLEEP, WOKEN, DARK, LIFTING } mode = AWAKE;
static bool power_seen;
static long long slept;
static pid_t shell;
static sd_bus *bus;
static sd_event *event;
static sd_event_source *cover, *deadline, *hotplug;

static void die(const char *what, int error) {
  fprintf(stderr, "quickshell-wake: %s: %s\n", what, strerror(abs(error)));
  exit(1);
}
static void must(int result, const char *what) {
  if (result < 0)
    die(what, result);
}
static void arm(sd_event_source *timer, uint64_t usec) {
  uint64_t now;
  must(sd_event_source_set_enabled(timer, usec ? SD_EVENT_ONESHOT : SD_EVENT_OFF), "timer");
  if (!usec)
    return;
  must(sd_event_now(event, CLOCK_MONOTONIC, &now), "timer");
  must(sd_event_source_set_time(timer, now + usec), "timer");
}

static bool read_text(const char *path, char *out, size_t size) {
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd < 0)
    return false;
  ssize_t n = read(fd, out, size - 1);
  close(fd);
  if (n < 0)
    return false;
  out[n] = 0;
  out[strcspn(out, "\n")] = 0;
  return true;
}
static long long read_number(const char *path) {
  char text[64];
  return read_text(path, text, sizeof text) && *text ? strtoll(text, NULL, 10) : -1;
}

/* how often this device's own wakeup sources have fired. */
static unsigned long long fired(const char *wake) {
  unsigned long long sum = 0;
  char path[PATH_MAX + 300];
  if (!*wake)
    return 0;
  snprintf(path, sizeof path, "%s/wakeup", wake);
  DIR *dir = opendir(path);
  for (struct dirent *e; dir && (e = readdir(dir));) {
    if (e->d_name[0] == '.')
      continue;
    snprintf(path, sizeof path, "%s/wakeup/%s/event_count", wake, e->d_name);
    long long n = read_number(path);
    sum += n > 0 ? (unsigned long long)n : 0;
  }
  if (dir)
    closedir(dir);
  return sum;
}

static void find_wake(struct device *d, const char *name) {
  char path[PATH_MAX + 300];
  struct stat st;
  d->wake[0] = 0;
  snprintf(path, sizeof path, "/sys/class/input/%s/device", name);
  if (!realpath(path, d->wake)) {
    d->wake[0] = 0;
    return;
  }
  while (strlen(d->wake) > strlen("/sys/devices")) {
    snprintf(path, sizeof path, "%s/wakeup", d->wake);
    if (stat(path, &st) == 0)
      return;
    *strrchr(d->wake, '/') = 0;
  }
  d->wake[0] = 0;
}

/* a grab taken with a key down would keep its release from niri, which would
 * then ignore the next press of that key: wait until everything is up. */
static bool held(const struct device *d) {
  unsigned long keys[BITS(KEY_CNT)] = {0};
  if (ioctl(d->fd, EVIOCGKEY(sizeof keys), keys) < 0)
    return false;
  for (size_t i = 0; i < BITS(KEY_CNT); i++)
    if (keys[i])
      return true;
  return false;
}
static void grab(struct device *d) {
  if (d->grabbed || held(d) || ioctl(d->fd, EVIOCGRAB, 1) < 0)
    return;
  d->grabbed = true;
  if (held(d)) { /* went down in between */
    ioctl(d->fd, EVIOCGRAB, 0);
    d->grabbed = false;
  }
}

static void close_devices(void) {
  for (int i = 0; i < used; i++) {
    sd_event_source_disable_unref(devices[i].source);
    close(devices[i].fd);
  }
  used = 0;
  hotplug = sd_event_source_disable_unref(hotplug);
  mode = AWAKE;
  arm(deadline, 0);
}
/* once every finger and button is up, so niri never gets half a press. */
static void release(void) {
  mode = LIFTING;
  for (int i = 0; i < used; i++)
    if (devices[i].grabbed && held(&devices[i])) {
      arm(deadline, LIFT_USEC);
      return;
    }
  close_devices();
}

static long long physical(const struct input_absinfo *a, int value) {
  return (long long)value * 1000 / (a->resolution > 0 ? a->resolution : 1);
}
/* the circle WakeGate.qml draws: half the short side across, in the middle,
 * where it is the same place however the panel is turned. */
static bool in_target(const struct device *d) {
  long long w = physical(&d->x, d->x.maximum - d->x.minimum);
  long long h = physical(&d->y, d->y.maximum - d->y.minimum);
  long long dx = physical(&d->x, d->x.value - d->x.minimum) - w / 2;
  long long dy = physical(&d->y, d->y.value - d->y.minimum) - h / 2;
  long long r = (w < h ? w : h) / 4;
  return dx * dx + dy * dy <= r * r;
}

static void touch_event(struct device *d, const struct input_event *e) {
  long long at = (long long)e->input_event_sec * 1000000 + e->input_event_usec;
  if (e->type == EV_ABS && e->code == ABS_X)
    d->x.value = e->value;
  else if (e->type == EV_ABS && e->code == ABS_Y)
    d->y.value = e->value;
  else if (e->type == EV_ABS && e->code == ABS_MT_TRACKING_ID && e->value >= 0)
    d->fingers++;
  else if (e->type == EV_KEY && e->code == BTN_TOUCH)
    d->down = e->value;
  if (e->type != EV_SYN || e->code != SYN_REPORT)
    return;
  if (d->down && !d->since) {
    d->since = at;
    d->one = in_target(d);
  } else if (!d->down && d->since) {
    bool tap = d->one && d->fingers <= 1 && in_target(d) && at - d->since <= TAP_USEC;
    d->since = 0;
    d->fingers = 0;
    if (!d->grabbed)
      return;
    /* the press first: the touch that brings up a gate isn't one of its taps. */
    if (tap)
      printf("press touch\n");
    if (mode == DARK) {
      printf("touched\n");
      arm(deadline, ANSWER_USEC);
    }
  }
}

static void key_event(struct device *d, const struct input_event *e) {
  bool key = e->type == EV_KEY && e->value == 1;
  /* the button driver sends KEY_WAKEUP at every resume, whatever woke it. */
  if (key && e->code == KEY_WAKEUP)
    return;
  if (mode == DARK && (key || e->type == EV_REL))
    printf("lit\n");
  else if (key && d->grabbed && e->code == KEY_POWER) {
    power_seen = true;
    if (mode == WOKEN)
      printf("power\n");
  } else if (key && d->grabbed && mode == WOKEN)
    printf("press %u\n", e->code);
}

static int on_device(sd_event_source *s, int fd, uint32_t revents, void *data) {
  struct device *d = data;
  struct input_event events[64];
  ssize_t n = read(fd, events, sizeof events);
  if (n < 0 && (errno == EAGAIN || errno == EINTR))
    return 0;
  if (n <= 0 || (revents & (EPOLLERR | EPOLLHUP))) { /* unplugged */
    sd_event_source_set_enabled(s, SD_EVENT_OFF);
    return 0;
  }
  for (size_t i = 0; i < (size_t)n / sizeof *events; i++)
    d->class == TOUCH ? touch_event(d, &events[i]) : key_event(d, &events[i]);
  if (mode == LIFTING)
    release();
  else if (!d->grabbed && (mode != DARK || d->class == TOUCH))
    grab(d);
  return 0;
}

static int on_hotplug(sd_event_source *s, const struct inotify_event *e, void *data) {
  (void)s, (void)e, (void)data;
  /* it may light the screens without us hearing: stop keeping touches. */
  if (mode == DARK)
    printf("lit\n");
  return 0;
}

static double area(const struct device *d) {
  return (double)physical(&d->x, d->x.maximum - d->x.minimum) * (double)physical(&d->y, d->y.maximum - d->y.minimum);
}

static void open_devices(bool dark) {
  close_devices();
  power_seen = false;
  int touch = -1;
  DIR *dir = opendir("/dev/input");
  for (struct dirent *e; dir && (e = readdir(dir)) && used < MAX_DEVICES;) {
    if (strncmp(e->d_name, "event", 5) != 0)
      continue;
    char path[PATH_MAX];
    snprintf(path, sizeof path, "/dev/input/%s", e->d_name);
    struct device d = {.fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC)};
    if (d.fd < 0)
      continue; /* inputplumber hides the devices it stands in for */
    unsigned long keys[BITS(KEY_CNT)] = {0}, rel[BITS(REL_CNT)] = {0}, props[BITS(INPUT_PROP_CNT)] = {0};
    ioctl(d.fd, EVIOCGBIT(EV_KEY, sizeof keys), keys);
    ioctl(d.fd, EVIOCGBIT(EV_REL, sizeof rel), rel);
    ioctl(d.fd, EVIOCGPROP(sizeof props), props);
    bool any = false;
    for (int k = 1; k < BTN_MISC; k++)
      any |= HAS(keys, k);
    if (HAS(props, INPUT_PROP_DIRECT) && HAS(keys, BTN_TOUCH) && ioctl(d.fd, EVIOCGABS(ABS_X), &d.x) >= 0 &&
        ioctl(d.fd, EVIOCGABS(ABS_Y), &d.y) >= 0)
      d.class = TOUCH;
    else if (HAS(keys, KEY_POWER) && !HAS(keys, KEY_VOLUMEUP) && !HAS(keys, KEY_ENTER))
      d.class = POWER;
    else if (any)
      d.class = KEYS;
    else if (dark && HAS(rel, REL_X))
      d.class = MOUSE;
    else {
      close(d.fd);
      continue;
    }
    /* the panel is the largest: a controller's touchpad can pose as one. */
    if (d.class == TOUCH && touch >= 0) {
      if (area(&d) > area(&devices[touch])) {
        struct device smaller = devices[touch];
        devices[touch] = d;
        close(smaller.fd);
        find_wake(&devices[touch], e->d_name);
      } else
        close(d.fd);
      continue;
    }
    if (d.class == TOUCH)
      touch = used;
    find_wake(&d, e->d_name);
    devices[used++] = d;
  }
  if (dir)
    closedir(dir);
  for (int i = 0; i < used; i++) {
    must(sd_event_add_io(event, &devices[i].source, devices[i].fd, EPOLLIN, on_device, &devices[i]), "device");
    if (!dark || devices[i].class == TOUCH)
      grab(&devices[i]);
  }
  if (dark)
    must(sd_event_add_inotify(event, &hotplug, "/dev/input", IN_CREATE, on_hotplug, NULL), "hotplug");
}

static bool grabbed(enum class class) {
  for (int i = 0; i < used; i++)
    if (devices[i].class == class && devices[i].grabbed)
      return true;
  return false;
}
static bool woke(enum class class) {
  for (int i = 0; i < used; i++)
    if (devices[i].class == class && *devices[i].wake && fired(devices[i].wake) > devices[i].count)
      return true;
  return false;
}
/* the interrupt that ended the suspend, by name: "" when the kernel has none. */
static void wake_irq(char *out, size_t size) {
  char path[64];
  long long irq = read_number("/sys/power/pm_wakeup_irq");
  snprintf(path, sizeof path, "/sys/kernel/irq/%lld/actions", irq);
  if (irq < 0 || !read_text(path, out, size))
    *out = 0;
}

/* only a button or a touch we are sure of, and can hear, is worth a gate. */
static const char *cause(void) {
  char irq[128];
  if (power_seen || woke(POWER) || !grabbed(POWER))
    return "power";
  if (read_number("/sys/power/suspend_stats/success") <= slept)
    return "other"; /* it never slept */
  wake_irq(irq, sizeof irq);
  if ((!strcmp(irq, "i8042") || woke(KEYS)) && grabbed(KEYS))
    return "key";
  if (woke(TOUCH) && grabbed(TOUCH))
    return "touch";
  return "other";
}

static bool on_ac(void) {
  bool on = false;
  char path[PATH_MAX], type[32];
  DIR *dir = opendir("/sys/class/power_supply");
  for (struct dirent *e; dir && (e = readdir(dir));) {
    snprintf(path, sizeof path, "/sys/class/power_supply/%s/type", e->d_name);
    if (e->d_name[0] == '.' || !read_text(path, type, sizeof type) || strcmp(type, "Mains") != 0)
      continue;
    snprintf(path, sizeof path, "/sys/class/power_supply/%s/online", e->d_name);
    on |= read_number(path) == 1;
  }
  if (dir)
    closedir(dir);
  return on;
}

static void take_lock(void) {
  sd_bus_error error = SD_BUS_ERROR_NULL;
  sd_bus_message *reply = NULL;
  int fd;
  int r = sd_bus_call_method(bus, LOGIN, "/org/freedesktop/login1", LOGIN ".Manager", "Inhibit", &error, &reply, "ssss",
                             "sleep", "Wake gate", "Goes black before sleeping", "delay");
  if (r < 0) {
    fprintf(stderr, "quickshell-wake: %s\n", error.message ? error.message : strerror(-r));
    exit(1);
  }
  must(sd_bus_message_read(reply, "h", &fd), "lock");
  must(lock = fcntl(fd, F_DUPFD_CLOEXEC, 3), "lock");
  sd_bus_message_unref(reply);
}
/* the counters are read last, so what stirs before the suspend isn't its end. */
static void let_sleep(void) {
  arm(cover, 0);
  if (lock < 0)
    return;
  for (int i = 0; i < used; i++)
    devices[i].count = fired(devices[i].wake);
  close(lock);
  lock = -1;
}

static int on_sleep(sd_bus_message *m, void *data, sd_bus_error *error) {
  (void)data, (void)error;
  int start;
  must(sd_bus_message_read(m, "b", &start), "sleep");
  if (start) {
    open_devices(false);
    mode = ASLEEP;
    slept = read_number("/sys/power/suspend_stats/success");
    printf("sleep\n");
    arm(cover, COVER_USEC);
    arm(deadline, ASLEEP_USEC);
  } else if (mode == ASLEEP) {
    let_sleep();
    printf("woke %s %d\n", cause(), on_ac());
    mode = WOKEN;
    arm(deadline, ANSWER_USEC);
    take_lock();
  }
  return 0;
}

static int on_cover(sd_event_source *s, uint64_t usec, void *data) {
  (void)s, (void)usec, (void)data;
  let_sleep();
  return 0;
}
static int on_deadline(sd_event_source *s, uint64_t usec, void *data) {
  (void)s, (void)usec, (void)data;
  if (mode == LIFTING) {
    close_devices();
    return 0;
  }
  /* a shell that hangs leaves its black surface up: only its end removes it.
   * quickshell.service starts it again. */
  if (mode != ASLEEP && getppid() == shell) {
    fprintf(stderr, "quickshell-wake: the shell stopped answering, ending it\n");
    kill(shell, SIGKILL);
  }
  exit(0);
}

static void request(const char *line) {
  if (!strcmp(line, "covered")) {
    if (mode == ASLEEP)
      let_sleep();
  } else if (!strcmp(line, "release")) {
    release();
  } else if (!strcmp(line, "dark")) {
    if (mode == ASLEEP || mode == WOKEN)
      return;
    if (mode != DARK)
      open_devices(true);
    mode = DARK;
    arm(deadline, 0);
  } else
    die("bad request", EINVAL);
}
static int on_stdin(sd_event_source *s, int fd, uint32_t events, void *data) {
  (void)s, (void)events, (void)data;
  static char line[64];
  static size_t length;
  ssize_t n = read(fd, line + length, sizeof line - 1 - length);
  if (n < 0 && (errno == EINTR || errno == EAGAIN))
    return 0;
  if (n <= 0)
    exit(0);
  length += (size_t)n;
  line[length] = 0;
  for (char *nl; (nl = strchr(line, '\n'));) {
    *nl = 0;
    request(line);
    length -= (size_t)(nl + 1 - line);
    memmove(line, nl + 1, length + 1);
  }
  if (length == sizeof line - 1)
    die("bad request", EINVAL);
  return 0;
}

int main(void) {
  shell = getppid();
  setvbuf(stdout, NULL, _IOLBF, 0);
  must(sd_event_default(&event), "event loop");
  must(sd_event_add_time_relative(event, &cover, CLOCK_MONOTONIC, 0, 0, on_cover, NULL), "timer");
  must(sd_event_add_time_relative(event, &deadline, CLOCK_MONOTONIC, 0, 0, on_deadline, NULL), "timer");
  must(sd_event_source_set_enabled(cover, SD_EVENT_OFF), "timer");
  must(sd_event_source_set_enabled(deadline, SD_EVENT_OFF), "timer");
  must(sd_bus_open_system(&bus), "system bus");
  must(sd_bus_set_exit_on_disconnect(bus, 1), "system bus");
  must(sd_bus_match_signal(bus, NULL, LOGIN, "/org/freedesktop/login1", LOGIN ".Manager", "PrepareForSleep", on_sleep, NULL),
       "sleep signal");
  must(sd_bus_attach_event(bus, event, 0), "system bus");
  take_lock();
  must(sd_event_add_io(event, NULL, STDIN_FILENO, EPOLLIN, on_stdin, NULL), "stdin");
  printf("ready\n");
  return sd_event_loop(event) < 0;
}
