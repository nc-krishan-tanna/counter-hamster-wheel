# Functional Design Questions — u15-mcp-server

Context: U1 already serves `/mcp` with four tools (`search_knowledge`, `get_item`, `get_item_links`, `propose_change`), agent proposals are already marked "AI agent", and U2's API can create and revoke service accounts. What is left for U15 is the `ask` tool in contract C2, how Admins give an agent its access, and how a Reader agent sees the propose tool.

## Q1. Should AI agents get the `ask` tool?

Contract C2 lists an `ask` tool that returns an AI-written answer with citations (U14). An agent is already an AI, so it can search and read items itself; `ask` costs model usage on the organisation's AI key.

A. Yes, sharing the organisation's existing limit of 60 answers a minute with people (Recommended)
B. Yes, with its own separate limit for agents
C. No: agents search and read, and write their own answers
X. Other (please specify)

[Answer]: A

## Q2. How does an Admin give an agent (for example Claude) its access?

Today an Admin can only create an agent account through the API; the web app has no screen for it.

A. U15 adds an "AI agents" section to Settings: create an agent with a name and a role, show its key once to copy, show the MCP address and short instructions for connecting Claude, and revoke it (Recommended)
B. API only for now; the setup guide explains the commands
C. Leave it to U20 (release and operations)
X. Other (please specify)

[Answer]: A

## Q3. What does an agent with a Reader account see of `propose_change`?

Readers cannot propose (AC2.11.3).

A. The tool is left out of a Reader agent's tool list, and refused if called anyway (Recommended)
B. The tool is listed for every agent and refused for Readers when called
X. Other (please specify)

[Answer]: A
