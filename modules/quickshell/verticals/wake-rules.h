/*
 * the wake gate's decisions, apart from everything that acts on them, so
 * wake.test.ts can try every combination. a gate that is wrong costs a stray
 * wake: whatever is missing or unknown here answers "wake normally".
 */
#include <stdbool.h>
#include <string.h>

#define PRESSES 3
#define MAX_RESUSPENDS 2

struct facts {
  bool covered;       /* the black was up before the suspend, and still is */
  bool slept;         /* the kernel counts one more suspend */
  const char *irq;    /* the interrupt that ended it, "" when not known */
  bool docked;        /* external power and an external display */
  bool shell_answers; /* the shell said, just now, */
  bool critical;      /* whether a critical notification is up */
  int resuspends;     /* suspends of our own in a row */
};

/* i8042 is the built-in keyboard's controller. power, a lid, a charger, a
 * touch and bluetooth all arrive on other interrupts. */
static inline bool may_ask(const struct facts *f) {
  return f->covered && f->slept && !strcmp(f->irq, "i8042") && !f->docked && f->shell_answers && !f->critical;
}

/* asked once more when a gate runs out: a dock or a notification may have
 * come, or the shell may have hung, while it was up. */
static inline bool may_resuspend(const struct facts *f) {
  return may_ask(f) && f->resuspends < MAX_RESUSPENDS;
}

struct presses {
  unsigned button; /* a key code, or TAP */
  int count;
};
#define TAP 0xffffffffu

/* true once one button was pressed often enough; another one starts over. */
static inline bool press(struct presses *p, unsigned button) {
  p->count = p->count && p->button == button ? p->count + 1 : 1;
  p->button = button;
  return p->count >= PRESSES;
}
