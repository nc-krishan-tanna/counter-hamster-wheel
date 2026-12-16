# NFR Requirements Questions — u9-extraction

Context: U9 reads new content with the organisation's AI model (functional design WF1, WF2). Each passage batch is one model call and each statement up to two more. Existing limits: the AI connection allows 4 calls at once per organisation per server copy for general use, with 6 separate slots for Ask answers (U14). NFR1: 95% of proposals within 5 minutes of the content being saved.

## Question 1
How much AI usage may extraction spend per organisation, to keep model costs predictable?

A) A daily cap of 2,000 passages read per organisation; past it, content waits until the next day and Admins are told once
B) No cap; every change is read
C) A daily cap Admins set in Settings, default 2,000 passages
X) Other (please specify)

[Answer]: C

## Question 2
Extraction runs in the background and shares the AI connection with impact checks, summaries and Ask. How much of it may extraction use?

A) At most 2 of the 4 general slots at once, never the 6 Ask slots, so impact checks and answers stay quick
B) All 4 general slots when free
C) Its own 2 extra slots, so it never competes
X) Other (please specify)

[Answer]: A

## Question 3
When a connection is first added, its whole history arrives at once (possibly thousands of documents). The 5-minute target cannot hold for that. How is it treated?

A) The first sync is a backfill: read in the background, newest first, and left out of the 5-minute measure; everyday changes jump ahead of it
B) Read in arrival order and counted like everything else
C) The first sync is not read at all; only changes after connecting become proposals
X) Other (please specify)

[Answer]: A
