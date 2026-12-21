#include <sys/stat.h>
#include <sys/xattr.h>
#include <sys/acl.h>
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

static uint64_t read_u64_be(const unsigned char *value) {
  uint64_t result = 0;
  for (size_t index = 0; index < 8; index++) result = (result << 8) | value[index];
  return result;
}

static int name_ok(const char *name) {
  return name[0] != '\0' && strchr(name, '/') == NULL && strcmp(name, ".") != 0 && strcmp(name, "..") != 0;
}

static int unchanged(const struct stat *a, const struct stat *b) {
  return a->st_dev == b->st_dev && a->st_ino == b->st_ino && a->st_nlink == b->st_nlink && a->st_mode == b->st_mode && a->st_uid == b->st_uid && a->st_gid == b->st_gid && a->st_flags == b->st_flags && a->st_size == b->st_size && a->st_mtimespec.tv_sec == b->st_mtimespec.tv_sec && a->st_mtimespec.tv_nsec == b->st_mtimespec.tv_nsec && a->st_ctimespec.tv_sec == b->st_ctimespec.tv_sec && a->st_ctimespec.tv_nsec == b->st_ctimespec.tv_nsec;
}

static int has_no_acl(int fd) {
  acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
  if (acl == NULL) return errno == ENOENT;
  acl_entry_t entry;
  int has_entry = acl_get_entry(acl, ACL_FIRST_ENTRY, &entry);
  acl_free(acl);
  return has_entry == 0;
}

/* Only replaces an ordinary, unlinked-from-other-names text file after comparing its complete old bytes. */
int main(int argc, char **argv) {
  if (argc != 4 || !name_ok(argv[2]) || !name_ok(argv[3]) || strcmp(argv[2], argv[3]) == 0) return 1;
  unsigned char *input = NULL;
  size_t used = 0;
  if (read_stdin(&input, &used) != 0) return 1;
  if (used < 16) { free(input); return 1; }
  uint64_t old_length = read_u64_be(input);
  uint64_t new_length = read_u64_be(input + 8);
  if (old_length > SIZE_MAX || new_length > SIZE_MAX || (size_t)old_length > SIZE_MAX - 16 || (size_t)new_length > SIZE_MAX - 16 - (size_t)old_length || used != 16 + (size_t)old_length + (size_t)new_length) { free(input); return 1; }
  size_t old_len = (size_t)old_length;
  size_t new_len = (size_t)new_length;
  int parent = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (parent < 0) { free(input); return 1; }
  char actual[PATH_MAX];
  if (fcntl(parent, F_GETPATH, actual) != 0 || strcmp(actual, argv[1]) != 0) { close(parent); free(input); return 1; }
  int original = openat(parent, argv[2], O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  if (original < 0) { close(parent); free(input); return 1; }
  struct stat before, current, temporary_stat;
  int temp = -1, created = 0, result = 1;
  if (fstat(original, &before) != 0 || !S_ISREG(before.st_mode) || before.st_nlink != 1 || before.st_uid != geteuid() || before.st_flags != 0 || (before.st_mode & 07000) != 0 || before.st_size < 0 || (uint64_t)before.st_size != old_length || flistxattr(original, NULL, 0, 0) != 0 || !has_no_acl(original)) goto done;
  unsigned char contents[65536];
  size_t offset = 0;
  while (offset < old_len) {
    size_t amount = old_len - offset;
    if (amount > sizeof(contents)) amount = sizeof(contents);
    ssize_t n = read(original, contents, amount);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0 || memcmp(contents, input + 16 + offset, (size_t)n) != 0) goto done;
    offset += (size_t)n;
  }
  unsigned char extra;
  ssize_t extra_count;
  do { extra_count = read(original, &extra, 1); } while (extra_count < 0 && errno == EINTR);
  if (extra_count != 0) goto done;
  temp = openat(parent, argv[3], O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (temp < 0 || fstat(temp, &temporary_stat) != 0) goto done;
  created = 1;
  if (flistxattr(temp, NULL, 0, 0) != 0 || !has_no_acl(temp)) goto done;
  offset = 0;
  while (offset < new_len) {
    size_t amount = new_len - offset;
    if (amount > 65536) amount = 65536;
    ssize_t n = write(temp, input + 16 + old_len + offset, amount);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) goto done;
    offset += (size_t)n;
  }
  if (fchown(temp, (uid_t)-1, before.st_gid) != 0 || fchmod(temp, before.st_mode & 0777) != 0 || fstat(original, &current) != 0 || !unchanged(&before, &current) || fstatat(parent, argv[2], &current, AT_SYMLINK_NOFOLLOW) != 0 || !unchanged(&before, &current) || fstatat(parent, argv[3], &current, AT_SYMLINK_NOFOLLOW) != 0 || current.st_dev != temporary_stat.st_dev || current.st_ino != temporary_stat.st_ino) goto done;
  /* POSIX rename is atomic, but the last comparison is not atomic with it. */
  if (renameat(parent, argv[3], parent, argv[2]) != 0) goto done;
  created = 0;
  result = 0;
done:
  if (created && fstatat(parent, argv[3], &current, AT_SYMLINK_NOFOLLOW) == 0 && current.st_dev == temporary_stat.st_dev && current.st_ino == temporary_stat.st_ino) unlinkat(parent, argv[3], 0);
  if (temp >= 0) close(temp);
  close(original);
  close(parent);
  free(input);
  return result;
}
