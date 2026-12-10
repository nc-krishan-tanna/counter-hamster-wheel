# NFR Design Questions: u13-connector-chatgpt

The NFR design review (`reviews/review-01.md`, R-01 and R-02) found that the first memory design does not hold.
- The worker container has a 1 GB memory limit (U8), and one document extraction may use up to 512 MB.
- An export import needs about 512 MB too: one conversation of up to 50 MB of JSON takes about 300 MB once read, plus buffers outside the JavaScript heap.
- Sharing the extraction queue keeps memory safe. But that queue runs one job at a time, so a 30-minute import would hold up every organisation's document uploads for that long.

## Question 1: Where export imports run, and the worker's memory
How should export imports fit the worker?

A) Give imports their own queue, one at a time, and raise the worker's memory limit from 1 GB to 1.5 GB. Uploads and imports never wait for each other; every deployment needs 0.5 GB more memory for the worker (Recommended)
B) Share the extraction queue and keep 1 GB. Memory stays as it is, but while an import runs (up to about 30 minutes), document uploads wait
C) Give imports their own queue and keep 1 GB, by cutting the largest conversation an import accepts from 50 MB to 20 MB and capping an import at about 256 MB. Rare very long conversations are skipped and listed as too large
X) Other (please specify)

[Answer]: C
