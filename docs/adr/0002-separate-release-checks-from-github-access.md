---
status: accepted
---

# Keep application updates independent of GitHub access

Kiroku needs a way to check for application updates even when a user keeps all engineering work offline. The update check uses public release information and needs no access to repositories, local record data or GitHub credentials. Decisions about downloading and installing an update remain separate from checking for it.
