#include <sys/stat.h>
#include <fcntl.h>
#include <limits.h>
#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int read_stdin(unsigned char **result, size_t *length) {
  unsigned char *buffer = NULL;
  size_t used = 0, capacity = 0;
  for (;;) {
    if (used == capacity) {
      size_t next = capacity == 0 ? 65536 : capacity * 2;
      if (next < capacity) { free(buffer); return 1; }
      unsigned char *grown = realloc(buffer, next);
      if (grown == NULL) { free(buffer); return 1; }
      buffer = grown;
      capacity = next;
    }
    size_t amount = capacity - used;
    if (amount > 65536) amount = 65536;
    ssize_t count = read(STDIN_FILENO, buffer + used, amount);
    if (count < 0 && errno == EINTR) continue;
    if (count < 0) { free(buffer); return 1; }
    if (count == 0) break;
    used += (size_t)count;
  }
  *result = buffer;
  *length = used;
  return 0;
}

/* Only creates a new file in the already-authorized parent directory. */
int main(int argc, char **argv) {
  if (argc != 3 || argv[2][0] == '\0' || strchr(argv[2], '/') != NULL || strcmp(argv[2], ".") == 0 || strcmp(argv[2], "..") == 0) return 1;
  unsigned char *buffer = NULL;
  size_t used = 0;
  if (read_stdin(&buffer, &used) != 0) return 1;
  int parent = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (parent < 0) { free(buffer); return 1; }
  char actual[PATH_MAX];
  if (fcntl(parent, F_GETPATH, actual) != 0 || strcmp(actual, argv[1]) != 0) { close(parent); free(buffer); return 1; }
  int target = openat(parent, argv[2], O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (target < 0) { close(parent); free(buffer); return 1; }
  int result = 1;
  size_t offset = 0;
  while (offset < used) {
    size_t amount = used - offset;
    if (amount > 65536) amount = 65536;
    ssize_t written = write(target, buffer + offset, amount);
    if (written < 0 && errno == EINTR) continue;
    if (written <= 0) goto done;
    offset += (size_t)written;
  }
  result = 0;
done:
  if (close(target) != 0) result = 1;
  close(parent);
  free(buffer);
  return result;
}
