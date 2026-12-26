// Node's directory APIs reopen a path. Keep both enumeration and file opens
// relative to the checked root descriptor, even when a directory moves.
#include <napi.h>
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#include <cstring>
#include <optional>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace {
struct Descriptor {
  int fd = -1;
  ~Descriptor() {
    if (fd >= 0) close(fd);
  }
};

std::string identity(const struct stat& info) {
  return std::to_string(info.st_dev) + ":" + std::to_string(info.st_ino);
}

struct Entry {
  std::string name;
  std::string id;
  const char* kind;
};

// Keep the original entry until we have verified the actual displaced file.
// A rename between a comparison and the swap must not discard a newer edit.
struct Publication {
  std::string original;
  std::optional<std::string> before, after;

  explicit Publication(const Napi::CallbackInfo& args)
      : original(args[4].As<Napi::String>().Utf8Value()) {
    if (!args[5].IsNull()) before = args[5].As<Napi::String>().Utf8Value();
    if (!args[6].IsNull()) after = args[6].As<Napi::String>().Utf8Value();
  }

  static bool matches(int parent, const char* name, const std::string& id,
                      std::string_view expected) {
    struct stat info;
    if (fstatat(parent, name, &info, AT_SYMLINK_NOFOLLOW) < 0 ||
        !S_ISREG(info.st_mode) || (info.st_mode & 0111) || identity(info) != id || info.st_nlink != 1)
      return false;
    Descriptor input{openat(parent, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)};
    if (input.fd < 0 || fstat(input.fd, &info) < 0 || identity(info) != id ||
        (info.st_mode & 0111) || info.st_size != static_cast<off_t>(expected.size())) return false;
    size_t offset = 0;
    char chunk[16384];
    while (offset < expected.size()) {
      const auto n = read(input.fd, chunk, sizeof(chunk));
      if (n <= 0 || static_cast<size_t>(n) > expected.size() - offset ||
          memcmp(chunk, expected.data() + offset, n) != 0) return false;
      offset += n;
    }
    struct stat current;
    return fstatat(parent, name, &current, AT_SYMLINK_NOFOLLOW) == 0 &&
           identity(current) == id && current.st_nlink == 1 && current.st_size == info.st_size &&
           current.st_ctimespec.tv_sec == info.st_ctimespec.tv_sec &&
           current.st_ctimespec.tv_nsec == info.st_ctimespec.tv_nsec;
  }

  bool publish(int parent, const std::string& name, bool archive) const {
    if (archive) {
      if (name.find('/') != std::string::npos || name.find('\0') != std::string::npos ||
          name == "." || name == ".." || !before || !after) return false;
    } else
    if ((name != "README.md" && name != "github-status.json") || (!after && !before))
      return false;
    const auto dest = name.c_str();
    if (before && !matches(parent, dest, original, *before)) return false;

    // A private staging directory keeps the displaced file out of the way
    // of other writers. On an uncertain result retain it for manual recovery.
    char tmp[] = ".kiroku-sync-XXXXXXXXXXXX";
    if (!mkdtempat_np(parent, tmp)) return false;
    Descriptor stage{openat(parent, tmp, O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)};
    struct stat info;
    if (stage.fd < 0 || fstat(stage.fd, &info) < 0 ||
        info.st_uid != geteuid() || (info.st_mode & 0077)) return false;
    const auto stageId = identity(info);
    auto cleanup = [&]() {
      struct stat current;
      if (fstatat(parent, tmp, &current, AT_SYMLINK_NOFOLLOW) == 0 &&
          identity(current) == stageId) unlinkat(parent, tmp, AT_REMOVEDIR);
    };
    const char* slot = "entry";
    std::string staged;
    if (after) {
      Descriptor out{openat(stage.fd, slot, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600)};
      if (out.fd < 0 || fstat(out.fd, &info) < 0) {
        cleanup();
        return false;
      }
      staged = identity(info);
      size_t offset = 0;
      // Before the swap only discard the exact prefix we wrote to our own inode.
      auto discard = [&]() {
        if (matches(stage.fd, slot, staged, std::string_view(*after).substr(0, offset)))
          unlinkat(stage.fd, slot, 0);
        cleanup();
        return false;
      };
      while (offset < after->size()) {
        auto n = write(out.fd, after->data() + offset, after->size() - offset);
        if (n <= 0) return discard();
        offset += n;
      }
      if (fsync(out.fd) < 0) return discard();
      if (!matches(stage.fd, slot, staged, *after)) return false;
    }
    if ((before && !matches(parent, dest, original, *before)) ||
        (after ? renameatx_np(stage.fd, slot, parent, dest, before ? RENAME_SWAP : RENAME_EXCL)
               : renameatx_np(parent, dest, stage.fd, slot, RENAME_EXCL)) < 0) {
      if (after && matches(stage.fd, slot, staged, *after)) unlinkat(stage.fd, slot, 0);
      cleanup();
      return false;
    }
    if (before) {
      if (!matches(stage.fd, slot, original, *before)) {
        if (!after || matches(parent, dest, staged, *after)) {
          if (renameatx_np(stage.fd, slot, parent, dest, after ? RENAME_SWAP : RENAME_EXCL) == 0 &&
              after && matches(stage.fd, slot, staged, *after)) unlinkat(stage.fd, slot, 0);
        }
        cleanup();
        return false;
      }
      if (unlinkat(stage.fd, slot, 0) < 0) return false;
    }
    cleanup();
    if (after) return matches(parent, dest, staged, *after);
    return fstatat(parent, dest, &info, AT_SYMLINK_NOFOLLOW) < 0 && errno == ENOENT;
  }
};

class Access final : public Napi::AsyncWorker {
 public:
  explicit Access(const Napi::CallbackInfo& args)
      : AsyncWorker(args.Env(), "kiroku:source"),
        reply(Napi::Promise::Deferred::New(args.Env())),
        root(args[0].As<Napi::String>().Utf8Value()),
        expected(args[1].As<Napi::String>().Utf8Value()),
        path(args[2].As<Napi::String>().Utf8Value()),
        operation(args[3].As<Napi::String>().Utf8Value()) {
    if (operation == "publish" || operation == "archive-edit" || operation == "archive-move") publication.emplace(args);
  }

  Napi::Promise::Deferred reply;

 private:
  std::string root, expected, path, operation;
  std::optional<Publication> publication;
  Descriptor file;
  std::string id;
  std::vector<Entry> entries;
  const char* code = "EIO";

  void fail(int error) {
    if (error == EEXIST) code = "EEXIST";
    if (error == ENOENT) code = "ENOENT";
    if (error == ENOTDIR) code = "ENOTDIR";
    if (error == EACCES || error == EPERM || error == ELOOP) code = "EACCES";
    SetError("Cannot access the collection entry");
  }

  void Execute() override {
    if (root.empty() || root[0] != '/' || root.find('\0') != std::string::npos ||
        path.empty() || path[0] == '/' || path.find('\0') != std::string::npos ||
        ("/" + path + "/").find("/../") != std::string::npos) {
      return fail(EACCES);
    }

    constexpr int flags = O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK;
    Descriptor base{open(root.c_str(), flags | O_DIRECTORY)};
    if (base.fd < 0) return fail(errno);
    struct stat info;
    if (fstat(base.fd, &info) < 0) return fail(errno);
    if (identity(info) != expected) return fail(EACCES);

    if (publication) {
      if (operation == "archive-move") {
        const auto& move = *publication;
        if (!move.before || !move.after || path.find('/') != std::string::npos ||
            path == "." || path == ".." ||
            (*move.before != "findings" && *move.before != "improvements" &&
             *move.before != "explorations")) return fail(EACCES);
        Descriptor from{openat(base.fd, move.before->c_str(), flags | O_DIRECTORY)};
        Descriptor to{openat(base.fd, "archive", flags | O_DIRECTORY)};
        if (from.fd < 0 || to.fd < 0 || fstat(to.fd, &info) < 0 || identity(info) != *move.after ||
            fstatat(from.fd, path.c_str(), &info, AT_SYMLINK_NOFOLLOW) < 0 ||
            !S_ISDIR(info.st_mode) || identity(info) != move.original) return fail(EACCES);
        if (renameatx_np(from.fd, path.c_str(), to.fd, path.c_str(), RENAME_EXCL) < 0)
          return fail(errno);
        if (fstatat(to.fd, path.c_str(), &info, AT_SYMLINK_NOFOLLOW) < 0 ||
            identity(info) != move.original) return fail(EACCES);
      } else if (!publication->publish(base.fd, path, operation == "archive-edit")) return fail(EACCES);
      return;
    }

    // Only single components are created, relative to the pinned parent.
    // An intervening file, directory or symlink must never be reused.
    if (operation == "mkdir" || operation == "create") {
      if (path == "." || path.find('/') != std::string::npos) return fail(EACCES);
      if (operation == "mkdir") {
        // Pin a private directory before publishing the requested name. Never
        // learn its identity from the destination after another writer can win.
        char temporary[] = ".kiroku-XXXXXXXXXXXX";
        if (!mkdtempat_np(base.fd, temporary)) return fail(errno);
        file.fd = openat(base.fd, temporary, flags | O_DIRECTORY);
        if (file.fd < 0 || fstat(file.fd, &info) < 0) return fail(errno);
        if (info.st_uid != geteuid() || (info.st_mode & 0077)) return fail(EACCES);
        id = identity(info);
        if (renameatx_np(base.fd, temporary, base.fd, path.c_str(), RENAME_EXCL) < 0) {
          const int error = errno;
          struct stat current;
          if (fstatat(base.fd, temporary, &current, AT_SYMLINK_NOFOLLOW_ANY) == 0 &&
              identity(current) == id)
            unlinkat(base.fd, temporary, AT_REMOVEDIR);
          return fail(error);
        }
        struct stat published;
        if (fstatat(base.fd, path.c_str(), &published, AT_SYMLINK_NOFOLLOW_ANY) < 0 ||
            identity(published) != id) return fail(EACCES);
        return;
      } else {
        file.fd = openat(base.fd, path.c_str(),
                         O_WRONLY | O_CLOEXEC | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
      }
      if (file.fd < 0 || fstat(file.fd, &info) < 0) return fail(errno);
      id = identity(info);
      return;
    }

    if (operation == "file") {
      // Reject devices and FIFOs before open. Check the opened object again.
      if (fstatat(base.fd, path.c_str(), &info, AT_SYMLINK_NOFOLLOW_ANY) < 0)
        return fail(errno);
      if (!S_ISREG(info.st_mode)) return fail(EACCES);
      file.fd = openat(base.fd, path.c_str(), flags);
      if (file.fd < 0) return fail(errno);
      struct stat actual;
      if (fstat(file.fd, &actual) < 0) return fail(errno);
      id = identity(actual);
      if (!S_ISREG(actual.st_mode) || identity(info) != id)
        return fail(EACCES);
      return;
    }

    if (operation != "directory" && operation != "list") return fail(EACCES);
    Descriptor target{openat(base.fd, path.c_str(), flags | O_DIRECTORY)};
    if (target.fd < 0) return fail(errno);
    if (operation == "directory") {
      if (fstat(target.fd, &info) < 0) return fail(errno);
      id = identity(info);
      return;
    }

    std::unique_ptr<DIR, decltype(&closedir)> dir(fdopendir(target.fd), closedir);
    if (!dir) return fail(errno);
    target.fd = -1;  // closedir now owns the descriptor.
    for (;;) {
      errno = 0;
      auto* entry = readdir(dir.get());
      if (!entry) {
        if (errno) fail(errno);
        return;
      }
      std::string name(entry->d_name);
      if (name == "." || name == "..") continue;
      if (fstatat(dirfd(dir.get()), name.c_str(), &info, AT_SYMLINK_NOFOLLOW) < 0)
        return fail(errno);
      const char* kind = S_ISDIR(info.st_mode) ? "directory" :
                         S_ISREG(info.st_mode) ? "file" :
                         S_ISLNK(info.st_mode) ? "link" : "other";
      entries.push_back({std::move(name), identity(info), kind});
    }
  }

  void OnOK() override {
    if (publication) {
      reply.Resolve(Env().Undefined());
    } else if (operation == "file" || operation == "create") {
      auto result = Napi::Object::New(Env());
      result.Set("fd", file.fd);
      result.Set("identity", id);
      reply.Resolve(result);
      file.fd = -1;  // Main closes the descriptor after the interruptible read.
    } else if (operation == "directory" || operation == "mkdir") {
      reply.Resolve(Napi::String::New(Env(), id));
    } else {
      auto result = Napi::Array::New(Env(), entries.size());
      uint32_t i = 0;
      for (const auto& entry : entries) {
        auto item = Napi::Object::New(Env());
        item.Set("name", entry.name);
        item.Set("identity", entry.id);
        item.Set("kind", entry.kind);
        result.Set(i++, item);
      }
      reply.Resolve(result);
    }
  }

  void OnError(const Napi::Error& error) override {
    error.Value().Set("code", code);
    reply.Reject(error.Value());
  }
};

Napi::Value accessEntry(const Napi::CallbackInfo& args) {
  if (!args[0].IsString() || !args[1].IsString() || !args[2].IsString() || !args[3].IsString() ||
      ((args[3].As<Napi::String>().Utf8Value() == "publish" ||
        args[3].As<Napi::String>().Utf8Value() == "archive-edit" ||
        args[3].As<Napi::String>().Utf8Value() == "archive-move")
         ? args.Length() != 7 || !args[4].IsString() ||
           (!args[5].IsNull() && !args[5].IsString()) ||
           (!args[6].IsNull() && !args[6].IsString())
         : args.Length() != 4)) {
    throw Napi::TypeError::New(args.Env(), "Invalid source request");
  }
  auto work = std::make_unique<Access>(args);
  auto promise = work->reply.Promise();
  work->Queue();
  work.release();  // AsyncWorker destroys itself after completion.
  return promise;
}

Napi::Object init(Napi::Env env, Napi::Object exports) {
  exports.Set("accessEntry", Napi::Function::New(env, accessEntry));
  return exports;
}
}  // namespace

NODE_API_MODULE(source, init)
