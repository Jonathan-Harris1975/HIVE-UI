# Private Cloudflare browser broker fixture

This is the offline broker that ran against the same Chromium image as the
headless acceptance test. It exposes no public Worker or browser port. Its
default entrypoint returns 404. The named binding is separate from the
single-use synthetic workflow. Do not publish a route or enable direct host
networking.

Compile the Python source as a text module if using Wrangler; the private
control-plane smoke used the exact same Python bytes inlined in the Worker
module. The test uses the pinned private browser image, UID 1000, no external
network, one expiring session and a fixed synthetic page. It refuses different
owner handles, accepts input and a frame only for the active owner, destroys
the container on revocation, and denies reopening with the revoked handle.

Verified in the private Cloudflare run: the synthetic owner opened the browser,
rendered a PNG and changed the display by clicking and typing. An alternate
owner could neither read the frame nor claim the slot. After revocation the
container had stopped, and reopening on the original handle was denied. The
test Worker was disabled again and no containers were left running.

This code has no real-site mode or external egress. Production still requires
a transport that enforces an approved destination list, an authenticated HIVE
viewer, and on-device acceptance. Never substitute this fixture for a live
browser setting.


A second private Workflow exercised the HIVE gate with genuinely signed,
synthetic HIVE cookies and the actual named Cloudflare service binding. It
denied missing and non-owner sessions, started the approved session, received
a frame, accepted input, and denied another owner's frame. Logout destroyed
the browser and reopening with the old cookie was denied. The initial 12-second
startup budget was too short from a cold container; the checked 26-second
budget succeeds. Both test Workers were disabled and no instances remained.
