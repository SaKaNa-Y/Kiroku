// Node's directory APIs reopen a path. Keep both enumeration and file opens
// relative to the checked root descriptor, even when a directory moves.
#include <napi.h>
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#include <memory>
#include <string>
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

class Access final : public Napi::AsyncWorker {
 public:
  explicit Access(const Napi::CallbackInfo& args)
      : AsyncWorker(args.Env(), "kiroku:source"),
        reply(Napi::Promise::Deferred::New(args.Env())),
        root(args[0].As<Napi::String>().Utf8Value()),
        expected(args[1].As<Napi::String>().Utf8Value()),
        path(args[2].As<Napi::String>().Utf8Value()),
        operation(args[3].As<Napi::String>().Utf8Value()) {}

  Napi::Promise::Deferred reply;

 private:
  std::string root, expected, path, operation;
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
    if (operation == "file" || operation == "create") {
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
  if (args.Length() != 4 || !args[0].IsString() || !args[1].IsString() ||
      !args[2].IsString() || !args[3].IsString()) {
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
