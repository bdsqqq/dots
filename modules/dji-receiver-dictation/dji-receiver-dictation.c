#include <dispatch/dispatch.h>
#include <errno.h>
#include <spawn.h>
#include <stdio.h>
#include <sys/wait.h>
#include <xpc/xpc.h>

extern char **environ;

static void apply_mapping(char *matching, char *mapping) {
  char *args[] = {"/usr/bin/hidutil", "property", "--matching", matching,
                  "--set", mapping, NULL};
  pid_t pid;
  int error = posix_spawn(&pid, args[0], NULL, NULL, args, environ);
  if (error != 0) {
    errno = error;
    perror("posix_spawn hidutil");
    return;
  }

  int status;
  pid_t result;
  do {
    result = waitpid(pid, &status, 0);
  } while (result == -1 && errno == EINTR);

  if (result == -1)
    perror("waitpid hidutil");
  else if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
    fprintf(stderr, "hidutil failed: status=%d\n", status);
}

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "usage: %s HIDUTIL_MATCHING HIDUTIL_MAPPING\n", argv[0]);
    return 64;
  }

  dispatch_queue_t queue = dispatch_get_main_queue();
  char *matching = argv[1];
  char *mapping = argv[2];
  xpc_set_event_stream_handler("com.apple.iokit.matching", queue,
                               ^(xpc_object_t event) {
    (void)event;
    /* HID service publication can precede the property becoming writable. */
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), queue,
                   ^{ apply_mapping(matching, mapping); });
  });

  apply_mapping(matching, mapping);
  dispatch_main();
}
