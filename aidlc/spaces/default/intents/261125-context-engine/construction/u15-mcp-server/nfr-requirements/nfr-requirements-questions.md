# NFR Requirements Questions — u15-mcp-server

Context: the speed targets are already set (NFR2: 95% of agent answers within 5 s through the read tools, which use no AI model; `ask` follows U14's 5 s / 10 s). `ask` shares the organisation's 60 answers a minute. Two things are still open.

## Q1. Should agents' search and read calls be limited?

Search and read tools use no AI model, but an agent stuck in a loop could send thousands of calls a minute and slow the service for everyone in the organisation.

A. 300 calls a minute per agent account; past it "try again shortly" with the seconds to wait (Recommended)
B. 600 calls a minute per organisation, shared by all its agents
C. No limit
X. Other (please specify)

[Answer]: A

## Q2. What is kept about what agents do?

A. Each tool call is logged with the tool name, the agent account, the outcome and the time taken, but not the question or search words; proposals are already kept with their history (Recommended)
B. As A, and the question or search words are kept for 7 days too, so an Admin can see what agents asked
C. Only the speed and error counts; no per-call log
X. Other (please specify)

[Answer]: A
