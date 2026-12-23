// niri-volume-key up|down: one press of a volume button on a handheld whose
// two buttons turn with the screen, so the upper or right-hand one is always
// volume up. niri spawns it per press and per repeat; it becomes wpctl.
//
// swapped only when all of this is known, within DEADLINE_MS: the built-in
// panel is on, `turned` lists its transform, and no other keyboard is holding
// the key. anything else is the plain direction: a press always changes the
// volume.
#include <cjson/cJSON.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/input.h>
#include <poll.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#define DEADLINE_MS 100
#define REPLY_MAX (1 << 20)
#define BUTTONS "/dev/input/by-path/platform-i8042-serio-0-event-kbd"

// native landscape has volume down on the left edge, volume up on the right.
// niri's transform turns the picture counter-clockwise, so it is how far the
// device is turned clockwise. a flip mirrors left and right before the turn
// and leaves the same edge on top, so it changes nothing here.
static const struct { const char *transform; bool swap; } turned[] = {
    { "Normal", false }, { "Flipped", false },       // up is on the right
    { "90", true },      { "Flipped90", true },      // down is on top
    { "180", true },     { "Flipped180", true },     // down is on the right
    { "270", false },    { "Flipped270", false },    // up is on top
};

static long now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static bool ready(int fd, short events, long deadline) {
    for (;;) {
        long left = deadline - now_ms();
        if (left <= 0) return false;
        struct pollfd p = { .fd = fd, .events = events };
        int n = poll(&p, 1, (int)left);
        if (n > 0) return true;
        if (n == 0 || errno != EINTR) return false;
    }
}

// niri's one-line reply to an Outputs request, or NULL.
static char *ask_outputs(long deadline) {
    static const char request[] = "\"Outputs\"\n";
    const char *path = getenv("NIRI_SOCKET");
    struct sockaddr_un addr = { .sun_family = AF_UNIX };
    if (!path || !*path || strlen(path) >= sizeof addr.sun_path) return NULL;
    strcpy(addr.sun_path, path);

    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    char *reply = malloc(REPLY_MAX + 1);
    if (fd < 0 || !reply) return NULL;
    if (connect(fd, (struct sockaddr *)&addr, sizeof addr) != 0) return NULL;
    if (send(fd, request, sizeof request - 1, MSG_NOSIGNAL) != (ssize_t)sizeof request - 1) return NULL;

    size_t used = 0;
    while (used < REPLY_MAX && ready(fd, POLLIN, deadline)) {
        ssize_t n = read(fd, reply + used, REPLY_MAX - used);
        if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (n <= 0) return NULL;
        char *end = memchr(reply + used, '\n', (size_t)n);
        used += (size_t)n;
        if (end) {
            *end = '\0';
            return reply;
        }
    }
    return NULL;
}

// BUILTIN is niri's own list (is_laptop_panel); the VM test names vkms's.
#ifndef BUILTIN
#define BUILTIN "eDP-", "LVDS", "DSI-"
#endif
static bool is_builtin(const char *connector) {
    static const char *const prefixes[] = { BUILTIN };
    for (size_t i = 0; i < sizeof prefixes / sizeof *prefixes; i++)
        if (strncmp(connector, prefixes[i], strlen(prefixes[i])) == 0) return true;
    return false;
}

static bool panel_swaps(long deadline) {
    char *reply = ask_outputs(deadline);
    cJSON *root = reply ? cJSON_Parse(reply) : NULL;
    const cJSON *outputs = cJSON_GetObjectItemCaseSensitive(
        cJSON_GetObjectItemCaseSensitive(root, "Ok"), "Outputs");
    const cJSON *output;
    cJSON_ArrayForEach(output, outputs) {
        if (!output->string || !is_builtin(output->string)) continue;
        // `logical` is null while the panel is off.
        const char *transform = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(
            cJSON_GetObjectItemCaseSensitive(output, "logical"), "transform"));
        if (!transform) continue;
        for (size_t i = 0; i < sizeof turned / sizeof *turned; i++)
            if (strcmp(transform, turned[i].transform) == 0) return turned[i].swap;
        return false;
    }
    return false;
}

// is `key` down on this device? the fd is left open, across exec too: closing
// an evdev fd waits for an rcu grace period, and would hold up wpctl.
static bool holds(const char *path, int key) {
    unsigned char keys[KEY_MAX / 8 + 1] = { 0 };
    int fd = open(path, O_RDONLY | O_NONBLOCK);
    return fd >= 0 && ioctl(fd, EVIOCGKEY(sizeof keys), keys) >= 0
        && (keys[key / 8] >> (key % 8) & 1);
}

// whether the device can send `key`, from sysfs: opening one that nothing else
// has open would wake it.
static bool can_send(const char *event, int key) {
    char path[300], line[512];
    snprintf(path, sizeof path, "/sys/class/input/%s/device/capabilities/key", event);
    FILE *f = fopen(path, "re");
    if (!f) return false;
    bool got = fgets(line, sizeof line, f) != NULL;
    fclose(f);
    if (!got) return false;
    // hex longs, the highest first.
    int bits = 8 * (int)sizeof(long);
    for (int word = key / bits; word > 0; word--) {
        char *space = strrchr(line, ' ');
        if (!space) return false;
        *space = '\0';
    }
    char *last = strrchr(line, ' ');
    return strtoul(last ? last + 1 : line, NULL, 16) >> (key % bits) & 1;
}

// niri binds can't tell keyboards apart, so ask the kernel who holds the key.
// only a key seen down elsewhere counts: a button already let go is a button.
static bool other_keyboard(int key) {
    if (holds(BUTTONS, key)) return false;
    DIR *dir = opendir("/dev/input");
    if (!dir) return false;
    struct dirent *entry;
    while ((entry = readdir(dir))) {
        char path[300];
        if (strncmp(entry->d_name, "event", 5) != 0 || !can_send(entry->d_name, key)) continue;
        snprintf(path, sizeof path, "/dev/input/%s", entry->d_name);
        if (holds(path, key)) return true;
    }
    return false;
}

int main(int argc, char **argv) {
    long deadline = now_ms() + DEADLINE_MS;
    if (argc != 2 || (strcmp(argv[1], "up") != 0 && strcmp(argv[1], "down") != 0)) {
        fprintf(stderr, "usage: niri-volume-key up|down\n");
        return 2;
    }
    bool up = strcmp(argv[1], "up") == 0;
    // the keyboards first: the sooner after the press, the surer the answer.
    if (!other_keyboard(up ? KEY_VOLUMEUP : KEY_VOLUMEDOWN) && panel_swaps(deadline)) up = !up;
    execlp("wpctl", "wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", up ? "5%+" : "5%-", (char *)NULL);
    perror("niri-volume-key: wpctl");
    return 127;
}
