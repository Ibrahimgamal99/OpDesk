# Configuration

OpDesk is configured in two places. The `backend/.env` file holds what the server needs
before it can start. The web UI's **Settings** page holds everything an operator changes
day to day.

## `backend/.env`

The installer writes this file (mode `600`) and keeps your values when you re-run it, including
variables it does not manage itself. The previous version is saved as `backend/.env.bak`.
[`.env.example`](../../.env.example) is the annotated list. The main groups:

| Variables | Purpose |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` | MySQL/MariaDB connection. |
| `DB_NAME`, `DB_CDR`, `DB_OpDesk` | The PBX config database (`asterisk`), the CDR database (`asteriskcdrdb`) and OpDesk's own. |
| `AMI_HOST`, `AMI_PORT`, `AMI_USERNAME`, `AMI_SECRET`, `AMI_CONTEXT` | The Asterisk Manager connection, and the dialplan context used for originated calls. |
| `ASTERISK_RECORDING_ROOT_DIR` | Where the recordings directory is mounted, when not at `/var/spool/asterisk/monitor/` (the directory the recorder writes to). Playback, the Recordings page and retention all use it; Settings → Recording only shows it. |
| `PORT`, `OPDESK_BIND_HOST` | Where the backend (Node.js) listens (default `127.0.0.1:8765`). |
| `OPDESK_LISTEN_PORT` | Optional. Overrides the listen port, for example to run a second instance next to the live one. |
| `OPDESK_SHADOW` | Optional, for that second instance. `1` makes it watch-only towards the PBX: read-only AMI actions, no Asterisk config writes or reloads, no recording deletes. It still writes its own database, so point `DB_OpDesk` at a copy. |
| `NGINX_HTTPS_PORT` | The public HTTPS port. Put into the URLs OpDesk hands out (softphone `wss://`) when it is not 443. |
| `OPDESK_DOMAIN`, `CORS_ALLOWED_ORIGINS` | The public hostname and the browser origins allowed to call the API. |
| `JWT_SECRET` | Signs sign-in tokens. Use a long random string; changing it signs everyone out. |
| `HTTPS_CERT`, `HTTPS_KEY`, `OPDESK_HTTPS_PORT` | Only for serving TLS from the backend directly. Leave the paths empty behind nginx. |
| `VAD_PYTHON` | The Python of the voice-activity venv (`backend/vad/.venv/bin/python`, set by the installer). Empty turns talk/silence analysis off. |
| `LOG_LEVEL` | `DEBUG`, `INFO` (default), `WARNING` or `ERROR`. |
| `OPDESK_ADMIN_PASSWORD` | Optional. Sets the `admin` password on every start while it is set. |
| `FCM_*`, `APNS_*`, `MOBILE_WAKE_*` | Mobile push. **Settings → Mobile Wake** overrides them; see [mobile-push.md](mobile-push.md). |

Restart after editing: `sudo systemctl restart opdesk`.

Secrets stored through the Settings page (CRM passwords and tokens, API secrets, push keys) are
returned masked as `********`. Saving the form with the mask unchanged keeps the stored value.

## Settings page

**Settings** in the sidebar (admins and supervisors; **Branding** and **API Keys** are admin-only) has these sub-tabs:

| Sub-tab | What it configures |
|---|---|
| **Branding** | The product name, tagline, logo and brand color shown in the header, on the sign-in page and in the browser tab. See [Branding](#branding). |
| **Integrations / CRM** | CRM URL and credentials (API key, Basic, Bearer or OAuth2), which call fields to push, wire key names, outcome remapping, duration format, direction filters, contact lookup, and a connection test. See [webhooks.md](../api/webhooks.md) and [contact-lookup.md](../api/contact-lookup.md). |
| **API Keys** | Machine-to-machine credentials, their scopes and an optional **Limit to** (groups, queues, extensions). See [overview.md](../api/overview.md#2-api-keys-machines). |
| **QoS** | RTP quality reporting into the CDR `userfield`. |
| **Analytics** | SLA thresholds, FCR window, short-abandon threshold. See [analytics.md](analytics.md). |
| **SIP TLS** | TLS transport for SIP endpoints. |
| **Mobile Wake** | RFC 8599 wake-up (hold time, settle window, mobile client marker), the Firebase service account and APNs `.p8` key, the Web Push (VAPID) keys, and the registered devices. See [mobile-push.md](mobile-push.md). |
| **Recording** | Turn recording on and pick the format: `wav`, `wav49`, `gsm`, `g722`, `ulaw`, `alaw` or `sln`. Set the recording root, which directions and extensions are recorded, and the retention period. Shows the storage used. |
| **Not-Ready Codes** | The pause reasons agents choose from when they go Not Ready, the after-call wrap-up time, and the daily shift reset (timers restart and idle agents sign off; nobody leaves a queue). |
| **Audit log** (admins, under **Logs**) | Who did what, and when: every create, update and delete made through the API; a supervisor or admin changing someone else's status (break, Available, queues, DND); listen, whisper and barge, hang-up, transfer, take-over and queue pause/login on someone else's extension, whether allowed or refused; every recording played or downloaded; every CSV/XLSX export; and every refused request (`403`). Filterable by action, entity, user and date. Entries are kept 365 days by default (the **Keep N days** picker on the page sets `AUDIT_RETENTION_DAYS`); older ones are removed nightly. |

Settings changes apply **live**, with no restart.

### Branding

**Settings → General → Branding** (admins only) replaces what people see, and nothing else:
the backend, the database, log lines and the Asterisk files OpDesk writes keep the OpDesk
name. Every field is optional; leaving one empty keeps the default, so an install that never
sets branding looks exactly as before.

| Field | Where it shows | Notes |
|---|---|---|
| **Product name** | Header, sign-in page, browser tab title, sentences that name the product (*"Sign in to …"*, *"Current … password"*) in every language, and the *Author* of exported Excel files. | Up to 40 characters. Empty: **OpDesk**. |
| **Tagline** | The line under the name in the header and on the sign-in page. | Up to 80 characters, the same text in every language. Empty: the translated default (*"Asterisk PBX real-time monitor"*). |
| **Logo** | Header, sign-in card, the browser tab icon, and browser call notifications (open tab or Web Push). | A square image: PNG, JPEG, WebP or SVG. The page scales raster images to 256 × 256 before saving; the stored logo must fit in 45 KB, so a large SVG is refused. |
| **Brand color** | Buttons, links, focus rings, selected items and brand gradients, in both themes. | Pick a preset or any hex color. **Default** goes back to the built-in blue. |

**How the color is applied.** One color is turned into the full accent set (hover, pressed and
tint shades) separately for the dark and the light theme. If the color would be hard to read
as text on that theme's cards (below 4.5:1 contrast), it is made lighter on the dark theme or
darker on the light theme until it reads; the page says so when that happens. Status, chart
and call-direction colors are not brand colors and never change, so a red brand does not make
calls look failed.

**When people see it.** The admin who saves sees it at once. Everyone else gets it the next time
a page loads, including the sign-in page, which reads it before anyone signs in. Each browser
caches the last branding it saw and applies it before the page draws, so a reload never
flashes the default look.

Branding is stored as four rows in the `OpDesk_settings` table (`BRAND_NAME`,
`BRAND_TAGLINE`, `BRAND_COLOR`, `BRAND_LOGO`). **Reset to defaults** on the page clears all four.

## Users, roles and teams

| Role | Sees and does |
|---|---|
| **Admin** | Everything, including Users, Groups, Logs and API keys. |
| **Supervisor** | What an admin assigned them (see [Teams and scope](#teams-and-scope)): live panels, queues, call log, recordings, analytics and reports for those agents and queues, and listen / whisper / barge if their monitor modes allow it. Breaks, queue login, DND, hang-up and transfer only where the assignment allows control. Sees their current team's agents under **Teams**, read-only; only an admin creates or changes users. |
| **Agent** | Their own extension in full, and their group's colleagues as **presence only**: status, break reason and DND, never the caller, contact or timers. For the queues their group serves: how many callers are waiting and the longest wait. History (call log, recordings, call journey) is limited to their **own** extension, from the day it was given to them. They also get the contacts phonebook and the softphone. |

Admins create users under **Users** (link a user to an extension to give them a softphone)
and build teams under **Groups**. The sign-in password and the extension's SIP password are
separate: a user's password signs in to OpDesk only, and the SIP password (what phones
register with) is set in its own field on the user form, or kept as the PBX has it.
Unlinking a user from their extension, deactivating or deleting them gives that extension a
new random SIP password, so their phones sign out and the old password stops working. Every
user can change their own sign-in password and SIP password from their profile (click your
name in the top-right menu).

### Teams and scope

A **group** is a team: its agent extensions and the queues it serves. Every change to who is
where is kept with its date, so who may see a past call never changes afterwards.

**Agents.** An agent belongs to one group at a time, through their extension. Move them
from the user form (**Group**), from the group form (adding them to another group moves
them), or with one click on the Groups tab. A move takes effect **now**: calls before it
stay with the old group, calls after it belong to the new one. An agent can also be in no
group; then only admins, and supervisors assigned that extension directly, see them. Click
an agent in an expanded group row to see their group history.

**Supervisors.** On the user form, a supervisor is assigned any mix of:

| Assignment | Covers |
|---|---|
| **Group** | Its agents' calls for the time each agent was in the group, and its queues for the time they were linked to it. A new supervisor of a group sees the team's past too. |
| **Queue** | The whole queue, whoever answers, from the day it is assigned. |
| **Single extension** | That one agent, without their whole group, from the day it is assigned. |

Each assignment has a **May control** tick. Unticked, it is **view only**: the supervisor
sees it and may listen, whisper or barge (per their monitor modes), but cannot put agents on
a break, log them in or out of queues, turn DND on or off, hang up, transfer or take over a
call. A supervisor always sees their own extension. Removing an assignment removes access
to all of it, past included; changing a supervisor to another role, or deactivating them,
removes all their assignments.

**Shared queues.** When two groups serve the same queue, each group's supervisor sees the
queue's figures, its waiting callers and its unanswered and abandoned calls. A call that
the *other* team's agent answered stays in their Call History and counts in every queue
figure, but shows as "Answered by another team": no caller, agent or recording, and it
cannot be opened. A supervisor assigned the queue directly sees all of it.

**Rang but did not answer.** A queue that rings several agents at once (or a ring group)
rings each of them, but the call belongs to whoever answered it. An agent's Call History
and My Performance list only their own calls: the ones they answered or placed, and the
ones that rang them and nobody answered (missed and abandoned), and the **Today** line on
their Extensions card counts the same calls (clicking it opens that list). A call a
colleague took never shows there; its journey, which the colleague and their supervisor can open, shows
who it rang first. A supervisor whose agent only rang while someone outside their team took
the call sees it, without its recording, voice analysis or call quality. Anyone of the
viewer's who answered at any point, before a transfer included, keeps the whole call.

**Archiving.** Deleting a group archives it: it leaves the lists, its queue links and
supervisor assignments end, and its history stays (old reports keep its name). A group that
still has agents cannot be archived; move them first.

**API keys** read all data unless **Limit to** names groups, queues or extensions; a limited
key reads those (with their whole history) by the same rules.

**After upgrading** from a version without dated teams, every existing membership and
assignment counts "from the beginning", so nobody loses what they saw. Agents that were in
more than one group stay in all of them until an admin settles each one with the
**Keep in …** buttons on the Groups tab.

## Debugging

- **Logs page** (admins): a live AMI event console, off by default (turn on capture when you
  need it), a SIP trace, and a searchable log of every CRM delivery with request and response
  bodies and a manual resend.
- **Server logs:** `sudo journalctl -u opdesk -f`.
- **Browser:** open OpDesk once with `?debug=1`. The frontend then sends its lifecycle and SIP
  events to the server log as `CLIENT[session]` lines.
