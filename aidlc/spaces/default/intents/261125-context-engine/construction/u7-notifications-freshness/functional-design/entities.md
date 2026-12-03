# Entities — U7 notifications and freshness

Source of truth for U7's data shape. Answers are in `functional-design-questions.md` (summary confirmed). Items, versions, owners, review periods and confirmations stay in U3; users, groups, roles and email addresses stay in U2. U7 refers to them by id only.

```yaml
entities:
  - name: Notification
    description: One message for one recipient, shown in their web inbox. Every notification is in the inbox; email is an extra copy (Q4).
    attributes:
      - { name: notificationId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation (U2), constraints: "row-level security on this column" }
      - { name: recipientId, type: uuid, required: true, references: "User or ServiceAccount (U2)", constraints: "no foreign key (two possible tables); Notify checks it belongs to the current organisation (BR2.1)" }
      - { name: kind, type: enum, required: true, allowed: [item-stale, item.unowned, support-session-opened], constraints: "item.unowned is sent by U3 and support-session-opened by U2, both already calling Notify (NFR design Q1); U6 adds its proposal kinds; each kind is a fixed value, never free text" }
      - { name: subjectType, type: enum, required: true, allowed: [item, support-session], constraints: "taken from the caller's subject reference `<type>:<id>`" }
      - { name: subjectId, type: uuid, required: true, references: "Item (U3) for subjectType item; SupportSession (U2) for subjectType support-session" }
      - { name: createdAt, type: timestamp, required: true }
      - { name: createdOn, type: date, required: true, constraints: "UTC date of createdAt, set by the database" }
      - { name: readAt, type: timestamp, required: false, default: null }
      - { name: runDate, type: date, required: false, default: null, constraints: "set on item-stale reminders: the daily check's run date; used for the email cap" }
      - { name: emailQueuedAt, type: timestamp, required: false, default: null, constraints: "set when an email.send job is queued for this notification" }
      - { name: moreWaiting, type: integer, required: false, default: null, min: 1, constraints: "on the last capped reminder email of a run: how many more reminders are waiting in the inbox" }
    constraints:
      - "holds ids only, never item title or content (NFR6); the title is read when the inbox or email is shown"
      - "unique (organisationId, recipientId, kind, subjectType, subjectId, createdOn): a repeat on the same UTC day writes nothing and queues no email (NFR design Q2)"
    relationships:
      - { to: User or ServiceAccount, cardinality: "many-to-one", direction: "Notification -> recipient" }

  - name: NotificationPreference
    description: A person's choice to receive email for one kind of notification. No row means email is on (Q4).
    attributes:
      - { name: organisationId, type: uuid, required: true, references: Organisation (U2), constraints: "row-level security on this column" }
      - { name: userId, type: uuid, required: true, references: User (U2) }
      - { name: kind, type: enum, required: true, allowed: [item-stale, item.unowned, support-session-opened], constraints: "same list as Notification.kind" }
      - { name: email, type: boolean, required: true, default: true }
      - { name: updatedAt, type: timestamp, required: true }
    constraints:
      - "unique (organisationId, userId, kind)"
      - "there is no switch for the web inbox; it is always on"
    relationships:
      - { to: User, cardinality: "many-to-one", direction: "NotificationPreference -> User" }

  - name: ReminderLog
    description: One row each time the daily check reminds people about one item. Decides when the next weekly reminder is due (Q1) and makes a repeated run harmless.
    attributes:
      - { name: organisationId, type: uuid, required: true, references: Organisation (U2), constraints: "row-level security on this column" }
      - { name: itemId, type: uuid, required: true, references: Item (U3) }
      - { name: runDate, type: date, required: true, constraints: "UTC date of the daily check" }
      - { name: reviewedAt, type: timestamp, required: true, constraints: "the item's last review time when reminded, copied in the database from the item's stored value; a later review starts a new cycle" }
      - { name: recipientCount, type: integer, required: true, min: 0 }
      - { name: remindedAt, type: timestamp, required: true }
    constraints:
      - "unique (organisationId, itemId, runDate)"
    relationships:
      - { to: Item, cardinality: "many-to-one", direction: "ReminderLog -> Item" }

  - name: FreshnessRun
    description: One row per daily-check request for an organisation; tells whether that date's run finished, for the missed-run measure.
    attributes:
      - { name: organisationId, type: uuid, required: true, references: Organisation (U2), constraints: "row-level security on this column" }
      - { name: runDate, type: date, required: true }
      - { name: attempt, type: string, required: true, allowed: [first, cont-1, cont-2, cont-3] }
      - { name: finishedAt, type: timestamp, required: true }
      - { name: complete, type: boolean, required: true, constraints: "true when the request worked through every stale item" }
    constraints:
      - "unique (organisationId, runDate, attempt)"

  - name: AttentionEntry
    description: A derived row in a person's stale-and-due list (US5.3). Not stored.
    attributes:
      - { name: itemId, type: uuid, required: true }
      - { name: title, type: string, required: true }
      - { name: dueAt, type: timestamp, required: true, constraints: "last review time plus the review period" }
      - { name: state, type: enum, required: true, allowed: [stale, due-soon] }
```

## Summary

- **Notification**: one inbox entry per recipient; email is a copy sent through the job queue when the person has not switched it off.
- **NotificationPreference**: per person and per kind, email on or off; default on; no web-inbox switch.
- **ReminderLog**: one row per item per daily run that reminded anyone; drives the weekly repeat and makes a repeat run send nothing new.
- **FreshnessRun**: one row per daily-check request; records whether the date's run finished, for the missed-run alert.
- **AttentionEntry**: computed for the stale-and-due list from U3's items; nothing is stored.
