# Functional Design Questions — u9-extraction

Unit U9 turns new or changed content from connected tools into proposals (US1.6, US1.7; FR6.1 to FR6.4, NFR1).
Already built and reused: U8 publishes `content.changed` and serves the text through `GET /internal/ingestion/source-documents/{id}/versions/{contentHash}` and `.../release`; U4's gateway has an `extract` task and honours the organisation's hosted or self-run model (AC1.6.3); U6's `POST /proposals` takes origin `extraction`, sources (title, url) and an idempotency key; the worker acts as the organisation's extraction service account (Contributor).

Settled without a question (technical defaults):
- Only the changed part is re-read (AC1.7.2): U9 keeps a fingerprint (hash) of each passage it has already read per source document, never the text, and sends the model only new or changed passages with a little surrounding context.
- Repeat deliveries of the same version raise nothing new: the proposal's idempotency key is the source document id plus content hash plus statement fingerprint (AC1.7.1).
- Each source on an extracted proposal gains an `excerpt` (the passage it came from) beside its title and link (AC1.6.2).

## Question 1
A new statement doesn't match any existing item, so the proposal creates a new item. Who owns that item and gets the proposal to review? The extraction service account cannot own items.

A) The author of the original message or document, when they are a person in the organisation; otherwise the organisation's Admins
B) Always the organisation's Admins, who assign an owner when they approve
C) The owner of the closest related item the model found; otherwise the Admins
X) Other (please specify)

[Answer]: A

## Question 2
Most messages are chat, not rules or decisions. Which statements become proposals?

A) Only those the model rates as a clear rule, decision or process step with high confidence; the rest are dropped
B) High confidence raises a proposal; medium confidence raises one marked "unsure"; low is dropped
C) Everything the model extracts; owners reject what isn't useful
X) Other (please specify)

[Answer]: B

## Question 3
The same statement turns up again from another source (AC1.7.3), or after the first proposal was already decided. What happens?

A) An open proposal for the same change gains the new source; if it was already approved, the item gains the source with no new proposal; if it was rejected, nothing is raised
B) As A, but a rejected change is raised again when a new source repeats it
C) Always a new proposal that lists the earlier one as related
X) Other (please specify)

[Answer]: X) Other: same way github works - if same statement turns up again, it simply means that it is already in 'main' - perhaps we can add some strength to this node

## Question 4
The AI model is down for a long time (AC1.6.4). U8 removes stored text after 7 days. What should happen to content still waiting?

A) Keep waiting and keep the text until it is read, however long; show Admins a warning after 1 day
B) Wait up to 7 days, then mark it "not read" so an Admin can re-sync it later; warn Admins after 1 day
C) Wait up to 30 days with the text kept, then drop it with a warning
X) Other (please specify)

[Answer]: A

## Follow-up 1 (from Question 3)
A repeat of an already-approved statement raises no proposal; the item records the new place it was seen, without a review. What should that extra "strength" do?

A) Show and rank: the item shows "Seen in N places" with its sources, and items seen in more places rank a little higher in search and Ask answers
B) Show only
C) Show and refresh: each sighting also counts as the item being confirmed recently
X) Other (please specify)

[Answer]: A

## Follow-up 2 (from Question 3)
A repeat of a proposal still waiting for review adds the source and raises its "Seen in N places" count. A repeat of a change an owner already rejected:

A) Stays rejected; the rejected proposal records the sighting
B) Re-raised after 3 new sightings since the rejection
C) Re-raised every time
X) Other (please specify)

[Answer]: X) Other: re raise after 2 new sightings
