/*
 * quickshell-wake: an accidental wake gets a black screen asking for one
 * button three times instead of the desktop. two processes:
 *
 * - the watcher (no argument) lives as long as the shell. it holds logind's
 *   delay lock, starts a gate before each suspend and decides what the gate
 *   does after it (wake-rules.h). awake it is blocked, no device open.
 * - the gate (`quickshell-wake cover|dark`) is the black: wake-screen.c. one
 *   goes up before the suspend, the next one takes over after it and asks.
 *
 * no input device is ever grabbed. the gate is an ordinary wayland client on
 * top of the others, so its death, however it comes, gives everything back;
 * and the kernel kills it at a fixed time, set before its surface exists.
 *
 * screens off (`dark`) goes through a gate too: a touch asks, a key lights
 * them. the watcher turns the monitors off, and on again whenever that gate
 * ends. niri lights them on any input by itself, should both be gone.
 *
 * stdin, a line each. stdin closing means the shell is gone.
 *   critical 1|0   a critical notification is up
 *   dark           turn the screens off
 * stdout, a line each:
 *   ready          the lock is held
 *   state          answer with `critical` now: silence wakes normally
 */
#include "wake-gate.h"
#include "wake-rules.h"
#include <dirent.h>
#include <limits.h>
#include <linux/input.h>
#include <sys/epoll.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <systemd/sd-event.h>

#define COVER_USEC (3 * SEC / 2) /* logind itself waits 5 s */
#define ANSWER_USEC (1 * SEC)
#define LIT_USEC (9 * SEC) /* over a dark gate's own GATE_LIFE */
#define RETRY_USEC (SEC / 10)
#define RETRIES 10
#define MAX_WATCHED 64

struct gate {
  pid_t pid;
  int in, out;
  unsigned id;
  bool dark, covered, lit, asked;
  sd_event_source *io;
};

/* `old` stays up until `now` covers it, so the desktop never shows between. */
static struct gate *now, *old;
static int lock = -1, resuspends, retries, watched[MAX_WATCHED], watching;
static unsigned ids, leaving; /* leaving: the gate a suspend was asked for */
static bool sleeping, critical, slept, was_covered;
static int power[MAX_POWER], powers;
static enum { NOTHING, ASK, RESUSPEND } pending;
static long long suspends;
static char irq[128];
static sd_bus *bus;
static sd_event *event;
static sd_event_source *cover, *answer, *lit, *retry, *watches[MAX_WATCHED];

static void arm(sd_event_source *timer, uint64_t usec) {
  must(sd_event_source_set_enabled(timer, usec ? SD_EVENT_ONESHOT : SD_EVENT_OFF), "timer");
  if (usec)
    must(sd_event_source_set_time_relative(timer, usec), "timer");
}

static bool read_text(const char *path, char *out, size_t size) {
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  *out = 0;
  if (fd < 0)
    return false;
  ssize_t n = read(fd, out, size - 1);
  close(fd);
  out[n > 0 ? n : 0] = 0;
  out[strcspn(out, "\n")] = 0;
  return n > 0;
}
static long long read_number(const char *path) {
  char text[64];
  return read_text(path, text, sizeof text) && *text ? strtoll(text, NULL, 10) : -1;
}
/* the kernel clears it as each suspend starts, so it is never an older one. */
static void read_irq(void) {
  char path[64];
  long long n = read_number("/sys/power/pm_wakeup_irq");
  *irq = 0;
  snprintf(path, sizeof path, "/sys/kernel/irq/%lld/actions", n);
  if (n >= 0)
    read_text(path, irq, sizeof irq);
}

/* does any entry of a sysfs directory have `file` starting with `want`? */
static bool any(const char *dir, const char *file, const char *want, bool (*skip)(const char *dir, const char *name)) {
  bool found = false;
  char path[PATH_MAX], text[32];
  DIR *d = opendir(dir);
  for (struct dirent *e; d && !found && (e = readdir(d));) {
    if (e->d_name[0] == '.' || skip(dir, e->d_name))
      continue;
    snprintf(path, sizeof path, "%s/%s/%s", dir, e->d_name, file);
    found = read_text(path, text, sizeof text) && !strcmp(text, want);
  }
  if (d)
    closedir(d);
  return found;
}
static bool not_mains(const char *dir, const char *name) {
  char path[PATH_MAX], type[32];
  snprintf(path, sizeof path, "%s/%s/type", dir, name);
  return !read_text(path, type, sizeof type) || strcmp(type, "Mains") != 0;
}
static bool built_in(const char *dir, const char *name) {
  (void)dir;
  return strstr(name, "-eDP-") || strstr(name, "-LVDS-") || strstr(name, "-DSI-");
}
static bool docked(void) {
  return any("/sys/class/power_supply", "online", "1", not_mains) && any("/sys/class/drm", "status", "connected", built_in);
}

/* waits for niri's answer, so an off and an on are never swapped. */
static void monitors(bool on) {
  const char *path = getenv("NIRI_SOCKET");
  struct sockaddr_un to = {.sun_family = AF_UNIX};
  const struct timeval limit = {.tv_sec = 1};
  char reply[256];
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (!path || strlen(path) >= sizeof to.sun_path || fd < 0)
    return;
  strcpy(to.sun_path, path);
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof limit);
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &limit, sizeof limit);
  if (connect(fd, (struct sockaddr *)&to, sizeof to) < 0 ||
      dprintf(fd, "{\"Action\":{\"%s\":{}}}\n", on ? "PowerOnMonitors" : "PowerOffMonitors") < 0 ||
      read(fd, reply, sizeof reply) <= 0 || strncmp(reply, "{\"Ok\"", 5) != 0)
    fprintf(stderr, "quickshell-wake: niri did not turn the monitors %s\n", on ? "on" : "off");
  close(fd);
}

/* a dark gate that hangs would stay black once lit: the first input starts a
 * countdown here too. read only, and only while the screens are off. */
static void unwatch(void) {
  while (watching > 0) {
    sd_event_source_disable_unref(watches[--watching]);
    close(watched[watching]);
  }
}
static int on_watched(sd_event_source *s, int fd, uint32_t revents, void *data) {
  (void)data;
  struct input_event e[64];
  ssize_t n = read(fd, e, sizeof e);
  if ((n < 0 && errno != EAGAIN) || (revents & (EPOLLERR | EPOLLHUP)))
    sd_event_source_set_enabled(s, SD_EVENT_OFF);
  for (ssize_t i = 0; i < n / (ssize_t)sizeof *e; i++)
    if (e[i].type == EV_KEY && e[i].value == 1) {
      unwatch();
      arm(lit, LIT_USEC);
      return 0;
    }
  return 0;
}
static void watch(void) {
  unwatch();
  DIR *dir = opendir("/dev/input");
  for (struct dirent *e; dir && (e = readdir(dir)) && watching < MAX_WATCHED;) {
    char path[PATH_MAX];
    unsigned long keys[BITS(KEY_CNT)] = {0};
    snprintf(path, sizeof path, "/dev/input/%s", e->d_name);
    int fd = strncmp(e->d_name, "event", 5) ? -1 : open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0)
      continue;
    /* a gamepad lights nothing, and its sticks never rest. */
    ioctl(fd, EVIOCGBIT(EV_KEY, sizeof keys), keys);
    if ((!HAS(keys, BTN_TOUCH) && !HAS(keys, KEY_VOLUMEUP) && !HAS(keys, KEY_POWER) && !HAS(keys, KEY_ENTER)) ||
        sd_event_add_io(event, &watches[watching], fd, EPOLLIN, on_watched, NULL) < 0) {
      close(fd);
      continue;
    }
    watched[watching++] = fd;
  }
  if (dir)
    closedir(dir);
}

/* the end of a gate that turned the screens off turns them on. */
static void ended(struct gate *g) {
  sd_event_source_disable_unref(g->io);
  g->io = NULL;
  if (!g->dark)
    return;
  unwatch();
  if (!now || !now->dark || now->covered)
    arm(lit, 0);
  monitors(true);
}
static void drop(struct gate **which, const char *why) {
  struct gate *g = *which;
  if (!g)
    return;
  *which = NULL;
  if (why)
    fprintf(stderr, "quickshell-wake: waking, %s\n", why);
  kill(g->pid, SIGKILL);
  ended(g);
}

/* the desktop, now. */
static void wake(const char *why) {
  pending = NOTHING;
  arm(answer, 0);
  arm(retry, 0);
  drop(&now, why);
  drop(&old, NULL);
}

static void let_sleep(void) {
  arm(cover, 0);
  if (lock >= 0)
    close(lock);
  lock = -1;
}
static void take_lock(void) {
  if (lock < 0)
    lock = inhibit(bus, "delay", "Goes black before sleeping");
  if (lock < 0)
    exit(1);
}

static int on_exit_of(sd_event_source *s, const siginfo_t *info, void *data) {
  struct gate *g = data;
  sd_event_source_unref(s);
  if (g == now || g == old) {
    if (info->si_code != CLD_EXITED || info->si_status)
      fprintf(stderr, "quickshell-wake: a gate ended by itself (%d)\n", info->si_status);
    bool here = info->si_code == CLD_EXITED && !info->si_status, last = g == now;
    if (last)
      now = NULL;
    else
      old = NULL;
    ended(g);
    /* only its deadline may take a gate from a sleep that still asks after. */
    if (info->si_code == CLD_EXITED && (last || !sleeping))
      was_covered = false;
    if (here)
      resuspends = 0;
    if (last || (here && now && !now->dark))
      wake(here ? "somebody is there" : NULL);
    if (last && sleeping)
      let_sleep();
  }
  close(g->in);
  close(g->out);
  free(g);
  return 0;
}

static int on_gate(sd_event_source *s, int fd, uint32_t revents, void *data);
static void start(bool dark) {
  int in[2], out[2];
  struct gate *g = calloc(1, sizeof *g);
  pid_t self = getpid();
  drop(&old, NULL);
  if (!g || pipe2(in, O_CLOEXEC) < 0 || pipe2(out, O_CLOEXEC) < 0)
    die("gate", errno);
  g->id = ++ids;
  g->dark = dark;
  g->in = in[1];
  g->out = out[0];
  if ((g->pid = fork()) < 0)
    die("gate", errno);
  if (!g->pid) {
    sigset_t none;
    sigemptyset(&none);
    sigprocmask(SIG_SETMASK, &none, NULL);
    /* without a watcher nobody would end a dark gate. */
    if (prctl(PR_SET_PDEATHSIG, SIGKILL) < 0 || getppid() != self)
      _exit(1);
    dup2(in[0], STDIN_FILENO);
    dup2(out[1], STDOUT_FILENO);
    execl("/proc/self/exe", "quickshell-wake", dark ? "dark" : "cover", NULL);
    _exit(1);
  }
  close(in[0]);
  close(out[1]);
  sd_event_source *child;
  must(sd_event_add_child(event, &child, g->pid, WEXITED, on_exit_of, g), "gate");
  must(sd_event_add_io(event, &g->io, g->out, EPOLLIN, on_gate, g), "gate");
  old = now;
  now = g;
  if (dark)
    arm(lit, LIT_USEC); /* until it covers */
}
static void tell(char word) {
  if (now && write(now->in, &word, 1) != 1)
    wake("its gate is gone");
}

static void close_power(void) {
  while (powers > 0)
    close(power[--powers]);
}
static void ask_shell(int what) {
  pending = what;
  printf("state\n");
  arm(answer, ANSWER_USEC);
}
static void decide(bool shell_answers) {
  struct facts f = {.covered = was_covered && now && now->covered, .slept = slept, .irq = irq, .docked = docked(),
                    .shell_answers = shell_answers, .critical = critical, .resuspends = resuspends};
  int what = pending;
  pending = NOTHING;
  arm(answer, 0);
  if (what == ASK && may_ask(&f)) {
    now->asked = true;
    tell('a');
  } else if (what == RESUSPEND && may_resuspend(&f))
    tell('g');
  else if (what != NOTHING) {
    resuspends = 0;
    wake(!shell_answers ? "the shell does not answer" : critical ? "a critical notification" : f.docked ? "docked" : "asked enough");
  }
}

static int on_suspended(sd_bus_message *m, void *data, sd_bus_error *error) {
  (void)data, (void)error;
  if (!sd_bus_message_is_method_error(m, NULL) || sleeping || !now || now->id != leaving)
    return 0;
  /* logind may not have seen the gate's block lock go yet. */
  if (retries++ < RETRIES)
    arm(retry, RETRY_USEC);
  else
    wake("the suspend was refused");
  return 0;
}
static int on_retry(sd_event_source *s, uint64_t usec, void *data) {
  (void)s, (void)usec, (void)data;
  if (!now || now->id != leaving)
    return 0;
  if (sd_bus_call_method_async(bus, NULL, LOGIN, LOGIN_PATH, LOGIN ".Manager", "Suspend", on_suspended, NULL, "b", 0) < 0)
    wake("the suspend could not be asked for");
  return 0;
}

/* what a gate says: wake-gate.h. */
static int on_gate(sd_event_source *s, int fd, uint32_t revents, void *data) {
  (void)revents;
  struct gate *g = data;
  char word;
  if (read(fd, &word, 1) != 1) { /* its end follows */
    sd_event_source_set_enabled(s, SD_EVENT_OFF);
    return 0;
  }
  if (g != now)
    return 0;
  switch (word) {
  case 'c':
    g->covered = true;
    drop(&old, NULL);
    if (g->dark) {
      arm(lit, 0);
      watch();
      monitors(false);
    } else if (sleeping) {
      was_covered = true;
      let_sleep();
    } else if (pending == ASK)
      ask_shell(ASK);
    break;
  case 'l':
    g->lit = true;
    if (critical)
      wake("a critical notification");
    break;
  case 'u':
    if (g->dark)
      start(true); /* a new one, with a time of its own */
    else
      ask_shell(RESUSPEND);
    break;
  case 'k':
    /* counted before it is known to work, so a slow one can't start over. */
    resuspends++;
    retries = 0;
    leaving = g->id;
    on_retry(NULL, 0, NULL);
    break;
  }
  return 0;
}

static int on_sleep(sd_bus_message *m, void *data, sd_bus_error *error) {
  (void)data, (void)error;
  int starts;
  must(sd_bus_message_read(m, "b", &starts), "sleep");
  pending = NOTHING;
  arm(answer, 0);
  arm(retry, 0);
  sleeping = starts;
  if (starts) {
    was_covered = false;
    close_power();
    powers = open_power(power);
    suspends = read_number("/sys/power/suspend_stats/success");
    start(false);
    arm(cover, COVER_USEC);
    return 0;
  }
  let_sleep();
  take_lock();
  monitors(true);
  slept = read_number("/sys/power/suspend_stats/success") > suspends;
  read_irq();
  /* the only way to learn which interrupt a button uses. */
  fprintf(stderr, "quickshell-wake: resumed, interrupt \"%s\"%s\n", irq, slept ? "" : ", never slept");
  bool pressed = !powers;
  for (int i = 0; i < powers; i++)
    pressed |= power_pressed(&power[i]);
  close_power();
  struct facts f = {.covered = was_covered && !pressed, .slept = slept, .irq = irq, .docked = docked(),
                    .shell_answers = true, .critical = critical};
  if (may_ask(&f)) {
    /* a gate of its own, with a time of its own: the clock may have run on
     * through an s2idle suspend, and the one from before it be out of time. */
    start(false);
    pending = ASK;
    arm(answer, COVER_USEC);
  } else {
    resuspends = 0;
    wake("not a button's doing");
  }
  return 0;
}

static int on_cover(sd_event_source *s, uint64_t usec, void *data) {
  (void)s, (void)usec, (void)data;
  let_sleep();
  return 0;
}
static int on_answer(sd_event_source *s, uint64_t usec, void *data) {
  (void)s, (void)usec, (void)data;
  decide(false);
  return 0;
}
static int on_lit(sd_event_source *s, uint64_t usec, void *data) {
  (void)s, (void)usec, (void)data;
  if (now && now->dark)
    wake("a dark gate hangs");
  return 0;
}

static void request(const char *line) {
  if (!strcmp(line, "critical 1") || !strcmp(line, "critical 0")) {
    critical = line[9] == '1';
    if (pending != NOTHING && (critical || (now && now->covered)))
      decide(true);
    else if (critical && now && (now->lit || now->asked))
      wake("a critical notification");
  } else if (!strcmp(line, "dark")) {
    if (!now)
      start(true);
  } else
    die("bad request", EINVAL);
}
static int on_stdin(sd_event_source *s, int fd, uint32_t revents, void *data) {
  (void)s, (void)revents, (void)data;
  static char line[64];
  static size_t length;
  ssize_t n = read(fd, line + length, sizeof line - 1 - length);
  if (n < 0 && (errno == EINTR || errno == EAGAIN))
    return 0;
  if (n <= 0) {
    wake("the shell is gone");
    drop(&old, NULL);
    exit(0);
  }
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

int main(int argc, char **argv) {
  if (argc == 2 && (!strcmp(argv[1], "cover") || !strcmp(argv[1], "dark")))
    return gate_main(!strcmp(argv[1], "dark"));
  sigset_t child;
  sigemptyset(&child);
  sigaddset(&child, SIGCHLD);
  sigprocmask(SIG_BLOCK, &child, NULL);
  signal(SIGPIPE, SIG_IGN);
  setvbuf(stdout, NULL, _IOLBF, 0);
  must(sd_event_default(&event), "event loop");
  const struct {
    sd_event_source **timer;
    sd_event_time_handler_t run;
  } timers[] = {{&cover, on_cover}, {&answer, on_answer}, {&lit, on_lit}, {&retry, on_retry}};
  for (size_t i = 0; i < sizeof timers / sizeof *timers; i++) {
    must(sd_event_add_time_relative(event, timers[i].timer, CLOCK_MONOTONIC, 0, 1000, timers[i].run, NULL), "timer");
    arm(*timers[i].timer, 0);
  }
  must(sd_bus_open_system(&bus), "system bus");
  must(sd_bus_set_method_call_timeout(bus, 3 * SEC), "system bus");
  must(sd_bus_set_exit_on_disconnect(bus, 1), "system bus");
  must(sd_bus_match_signal(bus, NULL, LOGIN, LOGIN_PATH, LOGIN ".Manager", "PrepareForSleep", on_sleep, NULL), "sleep signal");
  must(sd_bus_attach_event(bus, event, 0), "system bus");
  take_lock();
  must(sd_event_add_io(event, NULL, STDIN_FILENO, EPOLLIN, on_stdin, NULL), "stdin");
  printf("ready\n");
  return sd_event_loop(event) < 0;
}
