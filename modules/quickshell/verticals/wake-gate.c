/*
 * quickshell-wake: turns the screens off, and keeps a touch or a volume button
 * in a pocket from lighting the desktop. the first one shows a prompt on
 * black; the same one three times within 5 s lights the desktop, else it goes
 * dark again. any other key and a mouse light it at once. nothing here
 * suspends, and it runs only while the screens are off.
 *
 * it is an ordinary window on top of the others, no device grabbed: its death,
 * however it comes, gives everything back. niri lights the screens on any
 * input by itself. the kernel ends it, hung or stopped too:
 * - by SIGKILL when the power button is pressed (`arm_power`), at any time;
 * - by SIGKILL LIFE seconds after the screens were lit (`end_within`).
 * both are set before the window exists; without them there is no gate.
 *
 * niri ignores the power button for 3 s after input lit the screens
 * (modules/niri/niri-power-key-monitors-off.patch). the prompt can last
 * longer, so `hold_sleep` has logind refuse to suspend during it.
 */
#include "layer-shell.h"
#include "shortcuts-inhibit.h"
#include <dirent.h>
#include <fcntl.h>
#include <linux/input.h>
#include <pango/pangocairo.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <sys/file.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <wayland-client.h>

#define PRESSES 3
#define ASK_MS 5000
#define LIFE 8 /* seconds; over ASK_MS, and DRAWN_MS before and after it */
#define DRAWN_MS 1000 /* at most: no frame comes to a screen that is off */
#define FOCUS_MS 150
#define TAP_MS 800
#define TAP 0xffffffffu

struct screen {
  struct wl_list link;
  uint32_t name;
  struct wl_output *output;
  struct wl_surface *surface;
  struct zwlr_layer_surface_v1 *layer;
  int scale, width, height;
};

/* COVERING: black, still lit. LIT: the prompt isn't on the screen yet. */
static enum { COVERING, DARK, LIT, ASKING } state = COVERING;
static long long until, unfocused; /* ms, 0 for none */
static unsigned button;            /* pressed last: a key code, or TAP */
static int count, fingers, hold = -1;
static timer_t deadline;
static struct wl_display *display;
static struct wl_compositor *compositor;
static struct wl_shm *shm;
static struct wl_seat *seat;
static struct wl_keyboard *keyboard;
static struct wl_pointer *pointer;
static struct wl_touch *touch;
static struct zwlr_layer_shell_v1 *shell;
static struct zwp_keyboard_shortcuts_inhibit_manager_v1 *inhibitors;
static struct wl_list screens;
static struct screen *touched;
static bool started, tapping;
static double touch_x, touch_y;
static long long touched_at;

static long long clock_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000LL + t.tv_nsec / 1000000;
}

static bool monitors_off(void) {
  const char *path = getenv("NIRI_SOCKET");
  const char ask[] = "{\"Action\":{\"PowerOffMonitors\":{}}}\n";
  struct sockaddr_un to = {.sun_family = AF_UNIX};
  char reply[256];
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (!path || strlen(path) >= sizeof to.sun_path)
    return false;
  strcpy(to.sun_path, path);
  bool off = !connect(fd, (struct sockaddr *)&to, sizeof to) && write(fd, ask, sizeof ask - 1) > 0 &&
             read(fd, reply, sizeof reply) >= 5 && !strncmp(reply, "{\"Ok\"", 5);
  close(fd);
  return off;
}
static _Noreturn void leave(const char *why) {
  if (why)
    fprintf(stderr, "quickshell-wake: no gate, %s\n", why);
  /* asked to turn the screens off, it does, gate or not. */
  if (!started)
    monitors_off();
  exit(why != NULL);
}

/* 0: never. the kernel's timer, with the one signal nothing holds off. */
static void end_within(int seconds) {
  const struct itimerspec at = {.it_value.tv_sec = seconds};
  if (timer_settime(deadline, 0, &at, NULL) < 0)
    leave("no deadline");
}
/* has the kernel send this process SIGKILL for each event of the power button.
 * the masks leave no other event of that device; the fds stay open. not the
 * keyboards that have such a key: unplugging one would end the gate too. */
static bool arm_power(void) {
  bool armed = false;
  DIR *dir = opendir("/dev/input");
  for (struct dirent *e; dir && (e = readdir(dir));) {
    char path[300];
    unsigned char keys[KEY_CNT / 8] = {0}, only[KEY_CNT / 8] = {0}, types[sizeof(long)] = {1 << EV_KEY};
    only[KEY_POWER / 8] = 1 << KEY_POWER % 8;
    struct input_mask masks[] = {{EV_SYN, sizeof types, (uintptr_t)types}, {EV_KEY, sizeof only, (uintptr_t)only}};
    snprintf(path, sizeof path, "/dev/input/%s", e->d_name);
    int fd = strncmp(e->d_name, "event", 5) ? -1 : open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0)
      continue;
    if (ioctl(fd, EVIOCGBIT(EV_KEY, sizeof keys), keys) >= 0 && keys[KEY_POWER / 8] & only[KEY_POWER / 8] &&
        !(keys[KEY_ENTER / 8] & 1 << KEY_ENTER % 8) &&
        !ioctl(fd, EVIOCSMASK, &masks[0]) && !ioctl(fd, EVIOCSMASK, &masks[1]) &&
        !fcntl(fd, F_SETSIG, SIGKILL) && !fcntl(fd, F_SETOWN, getpid()) && !fcntl(fd, F_SETFL, O_NONBLOCK | O_ASYNC))
      armed = true;
    else
      close(fd);
  }
  if (dir)
    closedir(dir);
  return armed;
}
/* a process of its own: the lock outlives a gate the power button killed by a
 * second, for niri's suspend to be refused, and never lasts longer than that. */
static void hold_sleep(void) {
  int ends[2];
  while (waitpid(-1, NULL, WNOHANG) > 0)
    ;
  if (pipe2(ends, O_CLOEXEC) < 0)
    leave("no pipe");
  if (!fork()) {
    dup2(ends[0], STDIN_FILENO);
    execl(INHIBIT, "systemd-inhibit", "--what=sleep", "--mode=block", "--who=Wake gate", "--why=The power button only lights the screen", "sh", "-c", "timeout 8 cat; sleep 1", NULL);
    _exit(1);
  }
  close(ends[0]);
  hold = ends[1];
}

/* the built-in screen is off beside another one, as with a TV. */
static bool tv(void) {
  bool off = false;
  DIR *dir = opendir("/sys/class/drm");
  for (struct dirent *e; dir && (e = readdir(dir));) {
    char path[300], enabled[9] = "";
    if (!strstr(e->d_name, "-eDP-") && !strstr(e->d_name, "-LVDS-") && !strstr(e->d_name, "-DSI-"))
      continue;
    snprintf(path, sizeof path, "/sys/class/drm/%s/enabled", e->d_name);
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    off |= read(fd, enabled, 8) > 0 && !strcmp(enabled, "disabled");
    close(fd);
  }
  if (dir)
    closedir(dir);
  return off;
}

/* drawing. sizes, colors and font: design/Tokens.qml, the bezel's. */
static void ink(cairo_t *c, bool strong) {
  double v = strong ? 0xF5 / 255.0 : 0x73 / 255.0;
  cairo_set_source_rgb(c, v, v, v);
}
static double radius(const struct screen *s) {
  return (s->width < s->height ? s->width : s->height) / 4.0;
}
static void draw_prompt(cairo_t *c, const struct screen *s) {
  double x = s->width / 2.0, y = s->height / 2.0;
  char text[64] = "Tap here or press volume three times";
  int w;
  if (count)
    snprintf(text, sizeof text, "%s %s", button == TAP ? "Tap" : button == KEY_VOLUMEUP ? "Press volume up" : "Press volume down",
             PRESSES - count == 1 ? "one more time" : "two more times");
  cairo_set_line_width(c, 1);
  ink(c, false);
  cairo_arc(c, x, y, radius(s), 0, 7);
  cairo_stroke(c);
  for (int i = 0; i < PRESSES; i++) {
    ink(c, i < count);
    cairo_arc(c, x + (i - (PRESSES - 1) / 2.0) * 22, y - 16, i < count ? 5 : 4.5, 0, 7);
    i < count ? cairo_fill(c) : cairo_stroke(c);
  }
  PangoLayout *layout = pango_cairo_create_layout(c);
  PangoFontDescription *font = pango_font_description_from_string("SF Pro Semi-Bold");
  pango_font_description_set_absolute_size(font, 14 * PANGO_SCALE);
  pango_layout_set_font_description(layout, font);
  pango_layout_set_text(layout, text, -1);
  pango_layout_get_pixel_size(layout, &w, NULL);
  ink(c, true);
  cairo_move_to(c, x - w / 2.0, y + 5);
  pango_cairo_show_layout(c, layout);
  pango_font_description_free(font);
  g_object_unref(layout);
}

static void noop(void) {}
#define NOOP ((void *)noop)
static void on_drawn(void);
static void frame(void *data, struct wl_callback *f, uint32_t time) {
  wl_callback_destroy(f);
  /* frames of an earlier state say nothing about this one. */
  if ((intptr_t)data == state)
    on_drawn();
}
static const struct wl_callback_listener frame_events = {frame};
static void buffer_done(void *data, struct wl_buffer *b) {
  wl_buffer_destroy(b);
}
static const struct wl_buffer_listener buffer_events = {buffer_done};
static void draw(struct screen *s) {
  if (!s->width || !s->height)
    return;
  int w = s->width * s->scale, h = s->height * s->scale;
  size_t size = (size_t)w * h * 4;
  int fd = memfd_create("quickshell-wake", MFD_CLOEXEC); /* zeros: black */
  if (fd < 0 || ftruncate(fd, size) < 0)
    leave("no buffer");
  if (state >= LIT) {
    void *pixels = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (pixels == MAP_FAILED)
      leave("no buffer");
    cairo_surface_t *image = cairo_image_surface_create_for_data(pixels, CAIRO_FORMAT_RGB24, w, h, w * 4);
    cairo_surface_set_device_scale(image, s->scale, s->scale);
    cairo_t *c = cairo_create(image);
    draw_prompt(c, s);
    cairo_destroy(c);
    cairo_surface_destroy(image);
    munmap(pixels, size);
  }
  struct wl_shm_pool *pool = wl_shm_create_pool(shm, fd, size);
  struct wl_buffer *buffer = wl_shm_pool_create_buffer(pool, 0, w, h, w * 4, WL_SHM_FORMAT_XRGB8888);
  wl_buffer_add_listener(buffer, &buffer_events, NULL);
  wl_shm_pool_destroy(pool);
  close(fd);
  wl_surface_set_buffer_scale(s->surface, s->scale);
  wl_surface_attach(s->surface, buffer, 0, 0);
  wl_surface_damage_buffer(s->surface, 0, 0, w, h);
  wl_callback_add_listener(wl_surface_frame(s->surface), &frame_events, (void *)(intptr_t)state);
  wl_surface_commit(s->surface);
}

/* what happens */
static void enter(int next, int ms) {
  state = next;
  until = clock_ms() + ms;
  struct screen *s;
  wl_list_for_each(s, &screens, link) draw(s);
}
static void on_drawn(void) {
  if (state == COVERING) {
    state = DARK;
    until = 0;
    if (!monitors_off())
      leave("niri keeps the screens on");
    end_within(0);
  } else if (state == LIT) {
    state = ASKING;
    until = clock_ms() + ASK_MS;
  }
}
static void on_time(void) {
  if (state != ASKING) {
    on_drawn();
    return;
  }
  close(hold);
  enter(COVERING, DRAWN_MS);
}
/* the press that lights the screens is not one of the three. */
static void on_first(void) {
  end_within(LIFE);
  hold_sleep();
  count = 0;
  enter(LIT, DRAWN_MS);
}
static void on_press(unsigned which) {
  count = count && which == button ? count + 1 : 1;
  button = which;
  if (count == PRESSES)
    leave(NULL);
  struct screen *s;
  wl_list_for_each(s, &screens, link) draw(s);
}

/* the keyboard */
static void keymap(void *data, struct wl_keyboard *k, uint32_t format, int fd, uint32_t size) {
  close(fd);
}
static void key_enter(void *data, struct wl_keyboard *k, uint32_t serial, struct wl_surface *surface, struct wl_array *held) {
  unfocused = 0;
}
static void key_leave(void *data, struct wl_keyboard *k, uint32_t serial, struct wl_surface *surface) {
  unfocused = clock_ms() + FOCUS_MS; /* maybe only to another screen */
}
static void key(void *data, struct wl_keyboard *k, uint32_t serial, uint32_t time, uint32_t code, uint32_t pressed) {
  if (pressed != WL_KEYBOARD_KEY_STATE_PRESSED || state == COVERING)
    return;
  if (code != KEY_VOLUMEUP && code != KEY_VOLUMEDOWN)
    leave(NULL);
  if (state == DARK)
    on_first();
  else if (state == ASKING)
    on_press(code);
}
static const struct wl_keyboard_listener keyboard_events = {keymap, key_enter, key_leave, key, NOOP, NOOP};

static void pointer_enter(void *data, struct wl_pointer *p, uint32_t serial, struct wl_surface *s, wl_fixed_t x, wl_fixed_t y) {
  wl_pointer_set_cursor(p, serial, NULL, 0, 0);
}
static void pointer_used(void) {
  if (state != COVERING)
    leave(NULL);
}
static const struct wl_pointer_listener pointer_events = {pointer_enter, NOOP, (void *)pointer_used, (void *)pointer_used, (void *)pointer_used, NOOP, NOOP, NOOP, NOOP};

static bool in_target(void) {
  if (!touched)
    return false;
  double x = touch_x - touched->width / 2.0, y = touch_y - touched->height / 2.0;
  return x * x + y * y <= radius(touched) * radius(touched);
}
static void touch_motion(void *data, struct wl_touch *t, uint32_t time, int32_t id, wl_fixed_t x, wl_fixed_t y) {
  touch_x = wl_fixed_to_double(x);
  touch_y = wl_fixed_to_double(y);
}
static void touch_down(void *data, struct wl_touch *t, uint32_t serial, uint32_t time, struct wl_surface *surface, int32_t id, wl_fixed_t x, wl_fixed_t y) {
  struct screen *s;
  touched = NULL;
  wl_list_for_each(s, &screens, link) if (s->surface == surface) touched = s;
  touch_motion(data, t, time, id, x, y);
  touched_at = clock_ms();
  tapping = ++fingers == 1 && state == ASKING && in_target();
  if (state == DARK)
    on_first();
}
static void touch_up(void *data, struct wl_touch *t, uint32_t serial, uint32_t time, int32_t id) {
  fingers -= fingers > 0;
  if (state == ASKING && tapping && in_target() && clock_ms() - touched_at <= TAP_MS)
    on_press(TAP);
  tapping = false;
}
static void touch_cancel(void *data, struct wl_touch *t) {
  fingers = 0;
  tapping = false;
}
static const struct wl_touch_listener touch_events = {touch_down, touch_up, touch_motion, NOOP, touch_cancel, NOOP, NOOP};

static void capabilities(void *data, struct wl_seat *s, uint32_t has) {
  if (has & WL_SEAT_CAPABILITY_KEYBOARD && !keyboard)
    wl_keyboard_add_listener(keyboard = wl_seat_get_keyboard(s), &keyboard_events, NULL);
  if (has & WL_SEAT_CAPABILITY_POINTER && !pointer)
    wl_pointer_add_listener(pointer = wl_seat_get_pointer(s), &pointer_events, NULL);
  if (has & WL_SEAT_CAPABILITY_TOUCH && !touch)
    wl_touch_add_listener(touch = wl_seat_get_touch(s), &touch_events, NULL);
  /* the last one of a kind was unplugged: a new one starts afresh. */
  if (!(has & WL_SEAT_CAPABILITY_KEYBOARD) && keyboard) {
    wl_keyboard_release(keyboard);
    keyboard = NULL;
  }
  if (!(has & WL_SEAT_CAPABILITY_POINTER) && pointer) {
    wl_pointer_release(pointer);
    pointer = NULL;
  }
  if (!(has & WL_SEAT_CAPABILITY_TOUCH) && touch) {
    wl_touch_release(touch);
    touch = NULL;
    touch_cancel(NULL, NULL);
  }
}
static const struct wl_seat_listener seat_events = {capabilities, NOOP};

/* the screens */
static void remove_screen(struct screen *s) {
  if (touched == s)
    touched = NULL;
  if (s->surface) {
    zwlr_layer_surface_v1_destroy(s->layer);
    wl_surface_destroy(s->surface);
  }
  wl_output_destroy(s->output);
  wl_list_remove(&s->link);
  free(s);
  if (started && wl_list_empty(&screens))
    leave("the screens are gone");
}
static void configure(void *data, struct zwlr_layer_surface_v1 *l, uint32_t serial, uint32_t width, uint32_t height) {
  struct screen *s = data;
  zwlr_layer_surface_v1_ack_configure(l, serial);
  s->width = width;
  s->height = height;
  draw(s);
}
static void closed(void *data, struct zwlr_layer_surface_v1 *l) {
  remove_screen(data);
}
static const struct zwlr_layer_surface_v1_listener layer_events = {configure, closed};
static void cover(struct screen *s) {
  s->surface = wl_compositor_create_surface(compositor);
  s->layer = zwlr_layer_shell_v1_get_layer_surface(shell, s->surface, s->output, ZWLR_LAYER_SHELL_V1_LAYER_OVERLAY, "quickshell-wake");
  zwlr_layer_surface_v1_set_anchor(s->layer, 15);
  zwlr_layer_surface_v1_set_exclusive_zone(s->layer, -1);
  zwlr_layer_surface_v1_set_keyboard_interactivity(s->layer, ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_EXCLUSIVE);
  zwlr_layer_surface_v1_add_listener(s->layer, &layer_events, s);
  /* niri's binds stay quiet, the volume ones too. */
  zwp_keyboard_shortcuts_inhibit_manager_v1_inhibit_shortcuts(inhibitors, s->surface, seat);
  wl_surface_commit(s->surface);
}
static void scale(void *data, struct wl_output *o, int32_t factor) {
  struct screen *s = data;
  s->scale = factor;
  draw(s);
}
static const struct wl_output_listener output_events = {NOOP, NOOP, NOOP, scale};

static void global(void *data, struct wl_registry *r, uint32_t name, const char *interface, uint32_t version) {
  if (!strcmp(interface, wl_compositor_interface.name))
    compositor = wl_registry_bind(r, name, &wl_compositor_interface, 4);
  else if (!strcmp(interface, wl_shm_interface.name))
    shm = wl_registry_bind(r, name, &wl_shm_interface, 1);
  else if (!strcmp(interface, wl_seat_interface.name) && !seat)
    wl_seat_add_listener(seat = wl_registry_bind(r, name, &wl_seat_interface, 5), &seat_events, NULL);
  else if (!strcmp(interface, zwlr_layer_shell_v1_interface.name))
    shell = wl_registry_bind(r, name, &zwlr_layer_shell_v1_interface, 1);
  else if (!strcmp(interface, zwp_keyboard_shortcuts_inhibit_manager_v1_interface.name))
    inhibitors = wl_registry_bind(r, name, &zwp_keyboard_shortcuts_inhibit_manager_v1_interface, 1);
  else if (!strcmp(interface, wl_output_interface.name)) {
    struct screen *s = calloc(1, sizeof *s);
    s->name = name;
    s->scale = 1;
    s->output = wl_registry_bind(r, name, &wl_output_interface, 2);
    wl_output_add_listener(s->output, &output_events, s);
    wl_list_insert(&screens, &s->link);
    if (started)
      cover(s);
  }
}
static void global_gone(void *data, struct wl_registry *r, uint32_t name) {
  struct screen *s, *next;
  wl_list_for_each_safe(s, next, &screens, link) if (s->name == name) remove_screen(s);
}
static const struct wl_registry_listener registry_events = {global, global_gone};

/* everything that has arrived, waiting up to `wait` ms for the first of it. */
static void turn(int wait) {
  struct pollfd fd = {.fd = wl_display_get_fd(display), .events = POLLIN};
  while (wl_display_prepare_read(display) < 0)
    if (wl_display_dispatch_pending(display) < 0)
      leave("the compositor is gone");
  wl_display_flush(display);
  if (poll(&fd, 1, wait) > 0)
    wl_display_read_events(display);
  else
    wl_display_cancel_read(display);
  if (wl_display_dispatch_pending(display) < 0)
    leave("the compositor is gone");
}

int main(void) {
  struct sigevent end = {.sigev_notify = SIGEV_SIGNAL, .sigev_signo = SIGKILL};
  signal(SIGPIPE, SIG_IGN);
  /* the launcher waits for its commands to end. */
  if (daemon(1, 1) < 0)
    leave("no process");
  /* a second one would lie under the first. */
  char path[300];
  snprintf(path, sizeof path, "%s/quickshell-wake.lock", getenv("XDG_RUNTIME_DIR"));
  int only = open(path, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
  if (only >= 0 && flock(only, LOCK_EX | LOCK_NB) < 0)
    return 0;
  if (tv())
    leave(NULL);
  if (timer_create(CLOCK_MONOTONIC, &end, &deadline) < 0)
    leave("no deadline");
  end_within(LIFE);
  if (!arm_power())
    leave("no power button to end it");
  wl_list_init(&screens);
  if (!(display = wl_display_connect(NULL)))
    leave("there is no compositor");
  wl_registry_add_listener(wl_display_get_registry(display), &registry_events, NULL);
  wl_display_roundtrip(display);
  if (!compositor || !shm || !seat || !shell || !inhibitors || wl_list_empty(&screens))
    leave("the compositor can't do this");
  wl_display_roundtrip(display);
  struct screen *s;
  wl_list_for_each(s, &screens, link) cover(s);
  started = true;
  until = clock_ms() + DRAWN_MS;
  for (;;) {
    long long next = until && unfocused ? (until < unfocused ? until : unfocused) : until ? until : unfocused;
    long long wait = next ? next - clock_ms() : -1;
    turn(next && wait < 0 ? 0 : (int)wait);
    if (unfocused && clock_ms() >= unfocused)
      leave("something else took the keyboard");
    if (until && clock_ms() >= until)
      on_time();
  }
}
