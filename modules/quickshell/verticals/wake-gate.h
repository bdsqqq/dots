/* what wake-gate.c (the watcher) and wake-screen.c (the gate) share. */
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <systemd/sd-bus.h>
#include <unistd.h>

#define LOGIN "org.freedesktop.login1"
#define LOGIN_PATH "/org/freedesktop/login1"
#define SEC 1000000ULL
#define BITS(n) (((n) + 8 * sizeof(long) - 1) / (8 * sizeof(long)))
#define HAS(a, b) (((a)[(b) / (8 * sizeof(long))] >> ((b) % (8 * sizeof(long)))) & 1)

/* one letter at a time between them.
 * to the gate:    a  ask for the presses      g  suspend, if still nobody came
 * to the watcher: c  the black is up          l  dark: a touch lit the screens
 *                 u  nobody answered          k  the way to suspend is clear */
int gate_main(bool dark);
#define MAX_POWER 8
int open_power(int fds[MAX_POWER]); /* every device with a power button, to listen to */
bool power_pressed(int *fd);        /* since the last time; -1 once unplugged */
int inhibit(sd_bus *bus, const char *mode, const char *why); /* a lock's fd, or -1 */

static inline void die(const char *what, int error) {
  fprintf(stderr, "quickshell-wake: %s: %s\n", what, strerror(abs(error)));
  exit(1);
}
static inline void must(int result, const char *what) {
  if (result < 0)
    die(what, result);
}
