/*
 * quickshell-awake: AwakeProvider.qml's one helper. it holds, for as long as
 * it lives, the two things that act on idleness:
 * - logind's IdleAction: an `idle` block lock, an fd logind hands out.
 * - daemons told by niri (swayidle): niri's org.freedesktop.ScreenSaver
 *   cookie, which niri drops with our bus connection.
 * the kernel closes both however the process dies, so nothing outlives it.
 *
 * stdin: a line per request, the time to stop at (epoch ms), 0 for never.
 *   stdin closing means the shell is gone.
 * stdout: `held <that time>` for each line, only while both are held.
 * exit 0: the time came, or the shell went. 1: a lock was refused or lost.
 *
 * the time is wall clock: the tile says "until 15:04", so a clock that is set
 * past it, or a suspend that sleeps through it, ends it at once.
 */
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <systemd/sd-bus.h>
#include <systemd/sd-event.h>
#include <unistd.h>

#define SAVER "org.freedesktop.ScreenSaver"
/* two calls fit in the 5 s the request has (awake.ts `timeoutMs`). */
#define CALL_USEC (2 * 1000000ULL)

static char owner[256];
static sd_event_source *deadline;

static void die(const char *what, int error) {
  fprintf(stderr, "quickshell-awake: %s: %s\n", what, strerror(abs(error)));
  exit(1);
}
static void must(int result, const char *what) {
  if (result < 0)
    die(what, result);
}

/* `auto_start` off: a missing niri is a failure, not a service to start. */
static sd_bus_message *call(sd_bus *bus, const char *name, const char *path,
                            const char *interface, const char *a,
                            const char *b, const char *c, const char *d) {
  sd_bus_message *m = NULL, *reply = NULL;
  must(sd_bus_message_new_method_call(bus, &m, name, path, interface, "Inhibit"), "message");
  must(c ? sd_bus_message_append(m, "ssss", a, b, c, d) : sd_bus_message_append(m, "ss", a, b), "message");
  must(sd_bus_message_set_auto_start(m, 0), "message");
  sd_bus_error error = SD_BUS_ERROR_NULL;
  int r = sd_bus_call(bus, m, CALL_USEC, &error, &reply);
  if (r < 0) {
    fprintf(stderr, "quickshell-awake: %s: %s\n", name, error.message ? error.message : strerror(-r));
    exit(1);
  }
  sd_bus_message_unref(m);
  return reply;
}

static int on_owner(sd_bus_message *m, void *data, sd_bus_error *error) {
  (void)data, (void)error;
  const char *name, *before, *after;
  must(sd_bus_message_read(m, "sss", &name, &before, &after), "owner");
  if (strcmp(after, owner) != 0)
    die("niri let go of the screen saver name", ECONNRESET);
  return 0;
}

/* no events asked for: epoll still reports logind closing its end. */
static int on_lock(sd_event_source *s, int fd, uint32_t events, void *data) {
  (void)s, (void)fd, (void)events, (void)data;
  die("logind dropped the lock", EPIPE);
  return 0;
}

static int on_deadline(sd_event_source *s, uint64_t usec, void *data) {
  (void)s, (void)usec, (void)data;
  exit(0);
}

static void request(const char *line) {
  char *end;
  errno = 0;
  unsigned long long ms = strtoull(line, &end, 10);
  if (errno || end == line || *end || ms > UINT64_MAX / 1000 - 1)
    die("bad request", EINVAL);
  must(sd_event_source_set_time(deadline, ms * 1000), "deadline");
  must(sd_event_source_set_enabled(deadline, ms ? SD_EVENT_ONESHOT : SD_EVENT_OFF), "deadline");
  printf("held %llu\n", ms);
}

static int on_stdin(sd_event_source *s, int fd, uint32_t events, void *data) {
  (void)s, (void)events, (void)data;
  static char line[64];
  static size_t used;
  ssize_t n = read(fd, line + used, sizeof line - 1 - used);
  if (n < 0 && (errno == EINTR || errno == EAGAIN))
    return 0;
  if (n <= 0)
    exit(0);
  used += (size_t)n;
  line[used] = 0;
  for (char *nl; (nl = strchr(line, '\n'));) {
    *nl = 0;
    request(line);
    used -= (size_t)(nl + 1 - line);
    memmove(line, nl + 1, used + 1);
  }
  if (used == sizeof line - 1)
    die("bad request", EINVAL);
  return 0;
}

int main(void) {
  sd_event *event;
  sd_bus *system, *session;
  setvbuf(stdout, NULL, _IOLBF, 0);
  must(sd_event_default(&event), "event loop");
  must(sd_bus_open_system(&system), "system bus");
  must(sd_bus_open_user(&session), "session bus");
  must(sd_bus_set_exit_on_disconnect(session, 1), "session bus");

  /* never `sleep`: it would refuse `systemctl suspend` and the power key. */
  sd_bus_message *lock = call(system, "org.freedesktop.login1", "/org/freedesktop/login1",
                              "org.freedesktop.login1.Manager", "idle", "Keep Awake",
                              "Turned on in the control center", "block");
  int fd;
  must(sd_bus_message_read(lock, "h", &fd), "lock");
  must(fd = fcntl(fd, F_DUPFD_CLOEXEC, 3), "lock");
  sd_bus_message_unref(lock);
  sd_bus_flush_close_unref(system);
  must(sd_event_add_io(event, NULL, fd, 0, on_lock, NULL), "lock");

  /* watched before the cookie is asked for, so no change of owner is missed. */
  must(sd_bus_add_match(session, NULL,
                        "type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged',arg0='" SAVER "'",
                        on_owner, NULL),
       "owner");
  sd_bus_message *cookie = call(session, SAVER, "/org/freedesktop/ScreenSaver", SAVER, "Keep Awake",
                                "Turned on in the control center", NULL, NULL);
  snprintf(owner, sizeof owner, "%s", sd_bus_message_get_sender(cookie));
  sd_bus_message_unref(cookie);
  must(sd_bus_attach_event(session, event, 0), "session bus");

  must(sd_event_add_time(event, &deadline, CLOCK_REALTIME, 0, 0, on_deadline, NULL), "deadline");
  must(sd_event_source_set_enabled(deadline, SD_EVENT_OFF), "deadline");
  must(sd_event_add_io(event, NULL, STDIN_FILENO, EPOLLIN, on_stdin, NULL), "stdin");
  return sd_event_loop(event) < 0;
}
