// Exercise the package's release recognizer without a device or shell commands.
#include <assert.h>
#include <libinput.h>

struct libinput_event_touch { int slot, x, y; };
struct libinput_event { enum libinput_event_type type; struct libinput_event_touch touch; };
#define libinput_event_get_type(e) ((e)->type)
#define libinput_event_get_touch_event(e) (&(e)->touch)
#define libinput_event_touch_get_slot(t) ((t)->slot)
#define libinput_event_touch_get_x_transformed(t, w) ((t)->x)
#define libinput_event_touch_get_y_transformed(t, h) ((t)->y)
#define main lisgd_main
#include "lisgd.c"
#undef main

static const char *action;
int system(const char *command) {
	assert(!action);
	action = command;
	return 0;
}

static void start(int slot, int dx, int dy) {
	struct libinput_event e = { LIBINPUT_EVENT_TOUCH_DOWN, {slot, 500, 500} };
	touchdown(&e);
	if (dx || dy) {
		e.type = LIBINPUT_EVENT_TOUCH_MOTION;
		e.touch.x += dx;
		e.touch.y += dy;
		touchmotion(&e);
	}
}

static void up(int slot) {
	touchup(&(struct libinput_event){ LIBINPUT_EVENT_TOUCH_UP, {slot} });
}

static void three(int dx, int dy) {
	for (int i = 0; i < 3; i++) start(i, dx, dy);
}

static int failures;
static void expect(const char *scenario, const char *expected) {
	if (expected ? !action || strcmp(action, expected) : action != NULL) {
		fprintf(stderr, "%s: expected %s, got %s\n", scenario, expected ?: "none", action ?: "none");
		failures++;
	}
	action = NULL;
}

static void finish(const char *scenario, const char *expected) {
	up(1);
	up(0);
	assert(!action);
	up(2);
	expect(scenario, expected);
}

int main(void) {
	Gesture bindings[] = {
		{3, SwipeLR, EdgeAny, DistanceAny, ActModeReleased, "right"},
		{3, SwipeRL, EdgeAny, DistanceAny, ActModeReleased, "left"},
		{3, SwipeUD, EdgeAny, DistanceAny, ActModeReleased, "down"},
		{3, SwipeDU, EdgeAny, DistanceAny, ActModeReleased, "up"},
		{1, SwipeUD, EdgeTop, DistanceAny, ActModeReleased, "fallback"},
	};
	gestsarr = bindings;
	gestsarrlen = sizeof(bindings) / sizeof(*bindings);
	screenwidth = screenheight = 1000;
	distancethreshold = 50;
	timeoutms = 1500;
	for (int i = 0; i < MAXSLOTS; i++) resetslot(i);

	three(100, 0); finish("three right", "right");
	three(100, 0); start(3, -100, 0); up(0); up(3); up(1); up(2);
	expect("four, three agree", NULL);
	three(100, 0); start(3, -100, 0); start(4, 0, 100);
	up(0); up(1); up(2); up(3); up(4);
	expect("five, last direction differs", NULL);
	three(100, 0); start(3, 0, 0); up(3); finish("stationary fourth", NULL);
	three(100, 0); up(0); start(0, -100, 0); finish("slot reused, peak three", NULL);
	three(-100, 0); start(3, 0, 0); up(0); up(1); up(2); up(3);
	expect("stationary last", NULL);
	three(-100, 0); finish("three left after stationary last", "left");
	three(0, 100);
	touchup(&(struct libinput_event){ LIBINPUT_EVENT_TOUCH_CANCEL, {1} });
	up(0); up(2); expect("cancelled", NULL);
	three(0, 100); finish("three down after cancel", "down");
	three(0, -100); finish("three up", "up");
	three(0, -100); timedown.tv_sec -= 2; finish("timeout", NULL);
	touchdown(&(struct libinput_event){ LIBINPUT_EVENT_TOUCH_DOWN, {0, 500, 5} });
	touchmotion(&(struct libinput_event){ LIBINPUT_EVENT_TOUCH_MOTION, {0, 500, 105} });
	up(0);
	expect("one finger from top", "fallback");
	return failures != 0;
}
