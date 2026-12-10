# Functional Design Questions: u13-connector-chatgpt

Unit U13 reads ChatGPT project content: automatically where access exists, otherwise from an exported file (FR5.5, US1.4: AC1.4.1, AC1.4.2, AC1.4.3; requirements assumption A6; C4 open question).

**What I found (checked 2026-12-09):**
- The only automated access to ChatGPT content is OpenAI's **Compliance API**. It is ChatGPT Enterprise only and needs an Enterprise Compliance API key that a workspace owner creates. It delivers conversation messages as log events, and those logs are kept for about 30 days.
- OpenAI changed the conversation part of that API in 2026: the old route was removed on 5 June 2026.
- I found no official, current reference for reading a single **project's** content. Plus, Team and Business plans have no API at all.
- Every plan can **export** a person's data: a zip holding `conversations.json`, which has every conversation with its id, title, times and message tree. Exports are often larger than U8's 25 MB upload limit.

Sources: [Elastic: OpenAI ChatGPT Enterprise integration](https://www.elastic.co/docs/reference/integrations/openai_chatgpt_enterprise), [OpenAI community: Governance APIs for ChatGPT Enterprise](https://community.openai.com/t/governance-apis-for-chatgpt-enterprise/1139692), [OpenAI Compliance APIs 2026](https://www.buildmvpfast.com/blog/openai-enterprise-compliance-audit-logs-dashboard-2026), [ChatGPT Enterprise export](https://blog.ascendingdc.com/blog/chatgpt-enterprise-export-what-is-blocked/).

---

## Question 1: Automated access
The Compliance API exists only for ChatGPT Enterprise, its projects coverage is unconfirmed, and its routes changed this year. What should U13 build for AC1.4.1?

A) File import only in this Unit. The connector reports automated access as `not-supported`, and the Compliance API becomes a recorded follow-up once a customer on Enterprise can test it (Recommended)
B) Build both: the Compliance API for Enterprise organisations, using an Enterprise Compliance API key, plus file import for everyone else
C) Build the Compliance API only and leave file import for later
X) Other (please specify)

[Answer]: B

## Question 2: How an export comes in
An export holds many conversations, but U8's upload turns one file into one source document. How should an export enter the system?

A) An Admin adds a "ChatGPT projects" connection, and people upload exports to that connection. The file is stored, and the connection's next sync reads its conversations through the normal C4 connector path: one source document per conversation, duplicates removed and changes found like any other source (Recommended)
B) Through the ordinary document upload (`POST /uploads`): when the file is recognised as a ChatGPT export, U8 splits it into one source document per conversation
C) Through the ordinary document upload as one single document for the whole export
X) Other (please specify)

[Answer]: A

## Question 3: Which conversations
An export holds every conversation the person has, including private ones that are not in a project. Which are imported?

A) Only conversations that belong to a ChatGPT project. After the upload, the uploader picks which projects to bring in, and everything outside a project is never stored (Recommended)
B) Only conversations in a project, all projects, with no choice
C) Every conversation in the export
X) Other (please specify)

[Answer]: A

## Question 4: Size limit
ChatGPT exports are often hundreds of MB. What limit applies to an export upload?

A) 200 MB per export file, stored in the object store and read as a stream. The conversations themselves are kept under the usual sensitive-content policy, and the zip is deleted once its import finishes (Recommended)
B) Keep U8's 25 MB limit; people with a larger export are out of luck
C) 1 GB per export file
X) Other (please specify)

[Answer]: A

## Question 5: Malformed exports (AC1.4.3)
What counts as the "valid parts", and how is the rest reported?

A) Each conversation is checked on its own. Valid ones are imported, and each skipped one is listed with its title (or id) and the reason. The uploader sees an import report on the connection with counts and skipped items. A file that is not a ChatGPT export at all is refused whole, with a reason (Recommended)
B) The same per-conversation checks, but only counts are reported, not each skipped item
C) The whole file is refused when any part is malformed
X) Other (please specify)

[Answer]: A

## Question 6: A newer export of the same account
When someone uploads a newer export, how is it treated?

A) As an update: conversations are matched by their ChatGPT id, a changed conversation becomes a new version (so only the changed part produces a proposal, AC1.7.2), and a conversation missing from the newer export is left as it is, not deleted (Recommended)
B) As an update, and conversations missing from the newer export are removed
C) As a separate import with no matching
X) Other (please specify)

[Answer]: A

---

## Follow-up questions (from Question 1, answer B)

## Question 7: Projects through the Compliance API
The Compliance API may not say which project a conversation belongs to. If it does not, what should the Enterprise sync do?

A) Import only conversations it can tie to a chosen project. If the API cannot show projects, the connection says so, and that organisation uses export import (Recommended)
B) Import every conversation in the Enterprise workspace when projects cannot be told apart
C) The Admin picks which people's conversations are imported
X) Other (please specify)

[Answer]: A

## Question 8: History older than the API keeps
The Compliance API keeps conversation logs for about 30 days. How is older history handled for an Enterprise organisation?

A) The API sync covers the last 30 days onwards; older history comes in by uploading exports to the same connection, matched by conversation id so nothing is doubled (Recommended)
B) Only what the API still holds; no export upload on that connection
X) Other (please specify)

[Answer]: A
