# NFR Requirements Questions — U11 Microsoft 365 connector

U11 is a library inside `worker`, so its non-functional requirements are security, speed of bringing content in, and limits. Most targets follow from the functional design (`../functional-design/rules.md`) and from U8 and U10, and are not asked again.

## Q1. [Product owner] How quickly Teams chat must arrive when instant updates are on

The requirement on speed (NFR1) says 95% of new content should become a proposal within 5 minutes. U8 checks every 2 minutes when a connection has no instant updates, but only every 15 minutes when instant updates are working, because it then relies on pushes. The functional design gives instant updates to SharePoint and OneDrive files only (rules BR5.1 and BR5.7). So when the install has a public address, Teams channel messages, chosen group chats and transcripts would take up to 15 minutes. Google accepted the same gap for its transcripts; for chat it would be the main thing people post decisions in. What should U11 do?

A. Do not use instant updates when any Teams channel, group chat or meeting scope is chosen: the whole connection then runs on U8's 2-minute check, which meets the 5-minute target for everything (a few more calls to Microsoft)
B. Keep instant updates for files; accept that Teams chat and transcripts take up to 15 minutes when they are on, as an agreed exception to the 5-minute target
C. Add instant updates for the chosen Teams channels and group chats too: more Microsoft subscriptions, which Microsoft limits and may charge for, and more to confirm when the code is built; transcripts still on the regular check
X. Other (please specify)

[Answer]: B
