/*
 * the gate: black on every screen, and the prompt. started by wake-gate.c
 * before a suspend, or to turn the screens off.
 *
 * it cannot outstay its welcome. the kernel sends it SIGKILL at a time set
 * before its surface exists and never moved, which ends it hung or stopped.
 * with the screens off there is nothing to be locked out of; there the time
 * starts at the touch that lights them.
 *
 * keys and touches come from the compositor, as to any window: the surface has
 * the keyboard, and an inhibitor keeps niri's binds quiet. only the power
 * button is read from its device, and never grabbed: niri hears it as well. a
 * block lock held while asking makes niri's suspend fail, so that the press
 * opens the gate instead.
 *
 * exit 0: somebody is there. 1: something isn't as it should be. both wake.
 */
#include "wake-gate.h"
#include "layer-shell.h"
#include "presentation.h"
#include "shortcuts-inhibit.h"
#include "wake-rules.h"
#include <dirent.h>
#include <linux/input.h>
#include <pango/pangocairo.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <time.h>
#include <wayland-client.h>

#define COVER_LIFE 12 /* seconds, going to sleep and waking up included */
#define LIT_LIFE 8
#define ASK_MS 5000
#define SHOW_MS 1500  /* for the prompt to reach the screen */
#define BLACK_MS 400  /* no frame comes to a screen that is off */
#define LINGER_MS 1500
#define FOCUS_MS 150
#define TAP_MS 800
#define MAX_POWER 8

struct screen {
  struct wl_list link;
  uint32_t name;
  struct wl_output *output;
  struct wl_surface *surface;
  struct zwlr_layer_surface_v1 *layer;
  struct zwp_keyboard_shortcuts_inhibitor_v1 *inhibitor;
  bool inhibits;
  int scale, width, height;
};

static enum { BLACK, WAITING, SHOWING, ASKING, UNANSWERED, LEAVING } state = BLACK;
static bool dark;
static long long until, unfocused, life; /* ms, 0 for none */
static struct presses presses;
static struct wl_display *display;
static struct wl_compositor *compositor;
static struct wl_shm *shm;
static struct wl_seat *seat;
static struct wl_keyboard *keyboard;
static struct wl_pointer *pointer;
static struct wl_touch *touch;
static struct zwlr_layer_shell_v1 *shell;
static struct zwp_keyboard_shortcuts_inhibit_manager_v1 *inhibitors;
static struct wp_presentation *presentation;
static struct wl_list screens;
static struct screen *focus, *touched;
static int fingers, block = -1, power[MAX_POWER], powers;
static bool tapping;
static double touch_x, touch_y;
static long long touched_at;

static long long clock_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000LL + t.tv_nsec / 1000000;
}
static void say(char word) {
  if (write(STDOUT_FILENO, &word, 1) != 1)
    exit(1);
}
static _Noreturn void give_up(const char *why) {
  fprintf(stderr, "quickshell-wake: waking, %s\n", why);
  exit(1);
}
/* the kernel's own timer, with the one signal nothing can hold off. the clock
 * stands still in a suspend. */
static void end_within(int seconds) {
  timer_t timer;
  struct sigevent kill = {.sigev_notify = SIGEV_SIGNAL, .sigev_signo = SIGKILL};
  const struct itimerspec at = {.it_value.tv_sec = seconds};
  if (timer_create(CLOCK_MONOTONIC, &kill, &timer) < 0 || timer_settime(timer, 0, &at, NULL) < 0)
    die("deadline", errno);
  life = clock_ms() + seconds * 1000;
}

int inhibit(sd_bus *bus, const char *mode, const char *why) {
  sd_bus_error error = SD_BUS_ERROR_NULL;
  sd_bus_message *reply = NULL;
  int fd = -1;
  if (sd_bus_call_method(bus, LOGIN, LOGIN_PATH, LOGIN ".Manager", "Inhibit", &error, &reply, "ssss", "sleep", "Wake gate", why, mode) < 0 ||
      sd_bus_message_read(reply, "h", &fd) < 0) {
    fprintf(stderr, "quickshell-wake: no %s lock: %s\n", mode, error.message ? error.message : "failed");
    fd = -1;
  }
  fd = fd < 0 ? -1 : fcntl(fd, F_DUPFD_CLOEXEC, 3);
  sd_bus_message_unref(reply);
  sd_bus_error_free(&error);
  return fd;
}

/* drawing. sizes, colors and font: design/Tokens.qml, the bezel's. */
static const char *prompt(void) {
  static char text[64];
  if (!presses.count)
    return dark ? "Tap here three times" : "Press any button three times";
  const char *left = PRESSES - presses.count == 1 ? "one more time" : "two more times";
  if (dark)
    snprintf(text, sizeof text, "Tap %s", left);
  else
    snprintf(text, sizeof text, "Press %s %s",
             presses.button == KEY_VOLUMEUP     ? "volume up"
             : presses.button == KEY_VOLUMEDOWN ? "volume down"
                                                : "the same button",
             left);
  return text;
}
static void ink(cairo_t *c, bool strong) {
  double v = strong ? 0xF5 / 255.0 : 0x73 / 255.0;
  cairo_set_source_rgb(c, v, v, v);
}
static double radius(const struct screen *s) {
  return (s->width < s->height ? s->width : s->height) / 4.0;
}
static void draw_prompt(cairo_t *c, const struct screen *s) {
  double x = s->width / 2.0, y = s->height / 2.0;
  int w, h;
  cairo_set_line_width(c, 1);
  if (dark) {
    ink(c, false);
    cairo_arc(c, x, y, radius(s), 0, 7);
    cairo_stroke(c);
  }
  for (int i = 0; i < PRESSES; i++) {
    bool filled = i < presses.count;
    ink(c, filled);
    cairo_new_path(c);
    cairo_arc(c, x + (i - (PRESSES - 1) / 2.0) * 22, y - 16, filled ? 5 : 4.5, 0, 7);
    filled ? cairo_fill(c) : cairo_stroke(c);
  }
  PangoLayout *layout = pango_cairo_create_layout(c);
  PangoFontDescription *font = pango_font_description_from_string("SF Pro Semi-Bold");
  pango_font_description_set_absolute_size(font, 14 * PANGO_SCALE);
  pango_layout_set_font_description(layout, font);
  pango_layout_set_text(layout, prompt(), -1);
  pango_layout_get_pixel_size(layout, &w, &h);
  ink(c, true);
  cairo_move_to(c, x - w / 2.0, y + 5);
  pango_cairo_show_layout(c, layout);
  pango_font_description_free(font);
  g_object_unref(layout);
}

static void on_presented(void);
static void presented(void *data, struct wp_presentation_feedback *f, uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e, uint32_t g, uint32_t h) {
  wp_presentation_feedback_destroy(f);
  /* frames of an earlier state say nothing about this one. */
  if ((intptr_t)data == state)
    on_presented();
}
static void discarded(void *data, struct wp_presentation_feedback *f) {
  wp_presentation_feedback_destroy(f);
}
static void noop(void) {}
#define NOOP ((void *)noop)
static const struct wp_presentation_feedback_listener feedback_events = {NOOP, presented, discarded};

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
    die("buffer", errno);
  if (state == SHOWING || state == ASKING) {
    void *pixels = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (pixels == MAP_FAILED)
      die("buffer", errno);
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
  wp_presentation_feedback_add_listener(wp_presentation_feedback(presentation, s->surface), &feedback_events, (void *)(intptr_t)state);
  wl_surface_commit(s->surface);
}
static void draw_all(void) {
  struct screen *s;
  wl_list_for_each(s, &screens, link) draw(s);
}

/* what happens */
static void show_prompt(void) {
  state = SHOWING;
  until = clock_ms() + SHOW_MS;
  draw_all();
}
static void on_presented(void) {
  if (state == BLACK) {
    state = WAITING;
    until = 0;
    say('c');
  } else if (state == SHOWING) {
    state = ASKING;
    until = clock_ms() + ASK_MS;
  }
}
static void on_ask(void) {
  if (state != WAITING || dark)
    return;
  if (!powers)
    give_up("the power button can't be heard");
  if (!focus || !focus->inhibits)
    give_up("the keyboard is somebody else's");
  if (life - clock_ms() < SHOW_MS + ASK_MS + 500)
    give_up("the suspend took too long");
  sd_bus *bus;
  if (sd_bus_open_system(&bus) < 0 || sd_bus_set_method_call_timeout(bus, SEC) < 0 || (block = inhibit(bus, "block", "The power button wakes")) < 0)
    exit(1);
  show_prompt();
}
static void on_press(unsigned button) {
  if (press(&presses, button))
    exit(0);
  draw_all();
}
static void on_button(unsigned key) {
  if (key == KEY_WAKEUP) /* the button driver's, after every resume */
    return;
  if (state == UNANSWERED || (dark && state != BLACK))
    exit(0);
  if (state == ASKING)
    on_press(key);
}
static void on_power(void) {
  if (block < 0)
    exit(0);
  /* the desktop now; the lock until niri's suspend has been refused. */
  struct screen *s;
  wl_list_for_each(s, &screens, link) if (s->surface) {
    zwlr_layer_surface_v1_destroy(s->layer);
    wl_surface_destroy(s->surface);
    s->surface = NULL;
    s->width = 0;
  }
  state = LEAVING;
  until = clock_ms() + LINGER_MS;
}
static void on_time(void) {
  until = 0;
  switch (state) {
  case BLACK:
    on_presented();
    break;
  case SHOWING:
    give_up("the prompt never reached the screen");
  case ASKING:
    state = UNANSWERED;
    say('u');
    break;
  case LEAVING:
    exit(0);
  default:
    break;
  }
}

/* the keyboard */
static struct screen *screen_of(struct wl_surface *surface) {
  struct screen *s;
  wl_list_for_each(s, &screens, link) if (surface && s->surface == surface) return s;
  return NULL;
}
static void keymap(void *data, struct wl_keyboard *k, uint32_t format, int fd, uint32_t size) {
  close(fd);
}
static void key_enter(void *data, struct wl_keyboard *k, uint32_t serial, struct wl_surface *surface, struct wl_array *held) {
  focus = screen_of(surface);
  unfocused = 0;
}
static void key_leave(void *data, struct wl_keyboard *k, uint32_t serial, struct wl_surface *surface) {
  focus = NULL;
  unfocused = clock_ms() + FOCUS_MS; /* maybe only to another screen */
}
static void key(void *data, struct wl_keyboard *k, uint32_t serial, uint32_t time, uint32_t code, uint32_t pressed) {
  if (pressed == WL_KEYBOARD_KEY_STATE_PRESSED)
    on_button(code);
}
static const struct wl_keyboard_listener keyboard_events = {keymap, key_enter, key_leave, key, NOOP, NOOP};

/* a mouse lights the screens in niri, so it opens a dark gate. */
static void pointer_enter(void *data, struct wl_pointer *p, uint32_t serial, struct wl_surface *s, wl_fixed_t x, wl_fixed_t y) {
  wl_pointer_set_cursor(p, serial, NULL, 0, 0);
}
static void pointer_moved(void *data, struct wl_pointer *p, uint32_t time, wl_fixed_t x, wl_fixed_t y) {
  if (dark && state != BLACK)
    exit(0);
}
static void pointer_button(void *data, struct wl_pointer *p, uint32_t serial, uint32_t time, uint32_t button, uint32_t down) {
  if (dark && state != BLACK)
    exit(0);
}
static const struct wl_pointer_listener pointer_events = {pointer_enter, NOOP, pointer_moved, pointer_button, NOOP, NOOP, NOOP, NOOP, NOOP};

/* the touch that lights the screens is not one of the taps. */
static bool in_target(void) {
  if (!touched || !touched->width)
    return false;
  double x = touch_x - touched->width / 2.0, y = touch_y - touched->height / 2.0;
  return x * x + y * y <= radius(touched) * radius(touched);
}
static void touch_down(void *data, struct wl_touch *t, uint32_t serial, uint32_t time, struct wl_surface *surface, int32_t id, wl_fixed_t x, wl_fixed_t y) {
  fingers++;
  touched = screen_of(surface);
  touch_x = wl_fixed_to_double(x);
  touch_y = wl_fixed_to_double(y);
  touched_at = clock_ms();
  tapping = state == ASKING && fingers == 1 && in_target();
  if (dark && state == WAITING) {
    end_within(LIT_LIFE);
    say('l');
    show_prompt();
  }
}
static void touch_up(void *data, struct wl_touch *t, uint32_t serial, uint32_t time, int32_t id) {
  fingers -= fingers > 0;
  if (dark && state == ASKING && tapping && in_target() && clock_ms() - touched_at <= TAP_MS)
    on_press(TAP);
  tapping = false;
}
static void touch_motion(void *data, struct wl_touch *t, uint32_t time, int32_t id, wl_fixed_t x, wl_fixed_t y) {
  touch_x = wl_fixed_to_double(x);
  touch_y = wl_fixed_to_double(y);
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
    focus = NULL;
    unfocused = clock_ms() + FOCUS_MS;
  }
  if (!(has & WL_SEAT_CAPABILITY_POINTER) && pointer) {
    wl_pointer_release(pointer);
    pointer = NULL;
  }
  if (!(has & WL_SEAT_CAPABILITY_TOUCH) && touch) {
    wl_touch_release(touch);
    touch = NULL;
    fingers = 0;
    tapping = false;
  }
}
static const struct wl_seat_listener seat_events = {capabilities, NOOP};

/* the screens */
static void inhibiting(void *data, struct zwp_keyboard_shortcuts_inhibitor_v1 *i) {
  ((struct screen *)data)->inhibits = true;
}
static void not_inhibiting(void *data, struct zwp_keyboard_shortcuts_inhibitor_v1 *i) {
  ((struct screen *)data)->inhibits = false;
}
static const struct zwp_keyboard_shortcuts_inhibitor_v1_listener inhibitor_events = {inhibiting, not_inhibiting};

static void remove_screen(struct screen *s) {
  if (focus == s)
    focus = NULL;
  if (touched == s)
    touched = NULL;
  if (s->inhibitor)
    zwp_keyboard_shortcuts_inhibitor_v1_destroy(s->inhibitor);
  if (s->surface) {
    zwlr_layer_surface_v1_destroy(s->layer);
    wl_surface_destroy(s->surface);
  }
  wl_output_destroy(s->output);
  wl_list_remove(&s->link);
  free(s);
}
static void configure(void *data, struct zwlr_layer_surface_v1 *l, uint32_t serial, uint32_t width, uint32_t height) {
  struct screen *s = data;
  zwlr_layer_surface_v1_ack_configure(l, serial);
  s->width = width;
  s->height = height;
  draw(s);
  if (state == BLACK && !until)
    until = clock_ms() + BLACK_MS;
}
static void closed(void *data, struct zwlr_layer_surface_v1 *l) {
  remove_screen(data);
  if (wl_list_empty(&screens))
    give_up("the screens are gone");
}
static const struct zwlr_layer_surface_v1_listener layer_events = {configure, closed};

static void cover(struct screen *s) {
  s->surface = wl_compositor_create_surface(compositor);
  s->layer = zwlr_layer_shell_v1_get_layer_surface(shell, s->surface, s->output, ZWLR_LAYER_SHELL_V1_LAYER_OVERLAY, "quickshell-wake");
  zwlr_layer_surface_v1_set_anchor(s->layer, 15);
  zwlr_layer_surface_v1_set_exclusive_zone(s->layer, -1);
  zwlr_layer_surface_v1_set_keyboard_interactivity(s->layer, ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_EXCLUSIVE);
  zwlr_layer_surface_v1_add_listener(s->layer, &layer_events, s);
  s->inhibitor = zwp_keyboard_shortcuts_inhibit_manager_v1_inhibit_shortcuts(inhibitors, s->surface, seat);
  zwp_keyboard_shortcuts_inhibitor_v1_add_listener(s->inhibitor, &inhibitor_events, s);
  wl_surface_commit(s->surface);
}
static void scale(void *data, struct wl_output *o, int32_t factor) {
  struct screen *s = data;
  if (s->scale == factor)
    return;
  s->scale = factor;
  if (s->surface)
    draw(s);
}
static const struct wl_output_listener output_events = {NOOP, NOOP, NOOP, scale};

static bool started;
static void global(void *data, struct wl_registry *r, uint32_t name, const char *interface, uint32_t version) {
  if (!strcmp(interface, wl_compositor_interface.name))
    compositor = wl_registry_bind(r, name, &wl_compositor_interface, 4);
  else if (!strcmp(interface, wl_shm_interface.name))
    shm = wl_registry_bind(r, name, &wl_shm_interface, 1);
  else if (!strcmp(interface, wl_seat_interface.name) && !seat && version >= 5)
    wl_seat_add_listener(seat = wl_registry_bind(r, name, &wl_seat_interface, 5), &seat_events, NULL);
  else if (!strcmp(interface, zwlr_layer_shell_v1_interface.name))
    shell = wl_registry_bind(r, name, &zwlr_layer_shell_v1_interface, 1);
  else if (!strcmp(interface, zwp_keyboard_shortcuts_inhibit_manager_v1_interface.name))
    inhibitors = wl_registry_bind(r, name, &zwp_keyboard_shortcuts_inhibit_manager_v1_interface, 1);
  else if (!strcmp(interface, wp_presentation_interface.name))
    presentation = wl_registry_bind(r, name, &wp_presentation_interface, 1);
  else if (!strcmp(interface, wl_output_interface.name) && state != LEAVING) {
    struct screen *s = calloc(1, sizeof *s);
    if (!s)
      exit(1);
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
  if (started && wl_list_empty(&screens))
    give_up("the screens are gone");
}
static const struct wl_registry_listener registry_events = {global, global_gone};

static void open_power(void) {
  DIR *dir = opendir("/dev/input");
  for (struct dirent *e; dir && (e = readdir(dir)) && powers < MAX_POWER;) {
    char path[300];
    unsigned long keys[BITS(KEY_CNT)] = {0};
    snprintf(path, sizeof path, "/dev/input/%s", e->d_name);
    int fd = strncmp(e->d_name, "event", 5) ? -1 : open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0)
      continue;
    if (ioctl(fd, EVIOCGBIT(EV_KEY, sizeof keys), keys) >= 0 && HAS(keys, KEY_POWER))
      power[powers++] = fd;
    else
      close(fd);
  }
  if (dir)
    closedir(dir);
}
static void read_power(int *fd) {
  struct input_event e[64];
  ssize_t n;
  while ((n = read(*fd, e, sizeof e)) > 0)
    for (size_t i = 0; i < n / sizeof *e; i++)
      if (e[i].type == EV_KEY && e[i].code == KEY_POWER && e[i].value == 1 && state != LEAVING)
        on_power();
  if (n == 0 || errno != EAGAIN) { /* unplugged */
    close(*fd);
    *fd = -1;
  }
}

/* everything that has arrived, waiting up to `wait` ms for the first of it. */
static void turn(int wait, bool commands) {
  struct pollfd fds[2 + MAX_POWER] = {{.fd = wl_display_get_fd(display), .events = POLLIN}, {.fd = commands ? STDIN_FILENO : -1, .events = POLLIN}};
  for (int i = 0; i < powers; i++)
    fds[2 + i] = (struct pollfd){.fd = power[i], .events = POLLIN};
  while (wl_display_prepare_read(display) < 0)
    if (wl_display_dispatch_pending(display) < 0)
      give_up("the compositor is gone");
  if (wl_display_flush(display) < 0 && errno != EAGAIN)
    give_up("the compositor is gone");
  int n = poll(fds, 2 + powers, wait);
  if (fds[0].revents && n > 0) {
    if (wl_display_read_events(display) < 0)
      give_up("the compositor is gone");
  } else
    wl_display_cancel_read(display);
  /* the power button first: nothing the others say outranks it. */
  for (int i = 0; i < powers && n > 0; i++)
    if (fds[2 + i].revents)
      read_power(&power[i]);
  if (wl_display_dispatch_pending(display) < 0)
    give_up("the compositor is gone");
  if (n > 0 && fds[1].revents) {
    char word;
    if (read(STDIN_FILENO, &word, 1) != 1)
      exit(1);
    if (word == 'a')
      on_ask();
    else if (word == 'g' && state == UNANSWERED) {
      /* somebody may have come while the watcher thought about it. */
      turn(0, false);
      if (state != UNANSWERED)
        return;
      if (block >= 0)
        close(block);
      block = -1;
      say('k');
    }
  }
}

int gate_main(bool is_dark) {
  dark = is_dark;
  if (!dark)
    end_within(COVER_LIFE);
  signal(SIGPIPE, SIG_IGN);
  wl_list_init(&screens);
  open_power();
  if (!(display = wl_display_connect(NULL)))
    give_up("there is no compositor");
  wl_registry_add_listener(wl_display_get_registry(display), &registry_events, NULL);
  if (wl_display_roundtrip(display) < 0 || !compositor || !shm || !seat || !shell || !inhibitors || !presentation)
    give_up("the compositor can't do this");
  if (wl_display_roundtrip(display) < 0 || wl_list_empty(&screens))
    give_up("there is no screen");
  started = true;
  struct screen *s;
  wl_list_for_each(s, &screens, link) cover(s);
  for (;;) {
    long long next = until && unfocused ? (until < unfocused ? until : unfocused) : until ? until : unfocused;
    long long wait = next ? next - clock_ms() : -1;
    turn(next && wait < 0 ? 0 : (int)wait, true);
    if (unfocused && clock_ms() >= unfocused) {
      unfocused = 0;
      if (state == SHOWING || state == ASKING || (dark && state == WAITING))
        give_up("something else took the keyboard");
    }
    if (until && clock_ms() >= until)
      on_time();
  }
}
