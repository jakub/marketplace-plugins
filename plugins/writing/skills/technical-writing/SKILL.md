---
name: technical-writing
description: Write or edit technical prose for someone who missed the conversation. Use for issues, pull requests, substantive review replies, documentation, and design decisions. Skip ordinary chat and commit subjects.
---

# Technical writing

The reader knows their job. They missed the conversation that made the answer obvious to you. What do they need to do or decide after reading this? Put the fact that helps them most in the first few lines.

Read the guide for the piece you're writing. The examples follow one change through different readers' hands.

- [Issues](guides/issues.md) help someone pick up the work.
- [Pull requests and review replies](guides/pull-requests.md) help a reviewer judge a change.
- [Documentation](guides/documentation.md) helps someone use or understand the software.
- [Decisions](guides/decisions.md) help a future maintainer decide whether the reasoning still holds.

## Follow the change to its consequence

If your opening describes an implementation detail, follow it one step further. Who can do something they couldn't do before? Sometimes the answer is another program. Name the caller and the result it gets.

❌ We improved the reliability of provider selection.

✅ You can now delegate through a second Gemini subscription, even if you gave it a custom name.

Write in plain English. Name the actor when it matters who makes a choice or changes the data. Use the terms the reader will see in the product. When they need to look something up, give them the exact label, symbol, flag, or error. Keep the same name as you move between the example and the explanation.

## Give the reader enough to check your claim

Put the evidence beside the claim it supports. Say what you observed, what you inferred, and what remains open when that distinction affects the reader's decision.

❌ Batching makes the dashboard faster.

✅ The trace shows one lookup per page after batching. We haven't measured how long the page takes to display.

If you're recommending a choice, say which you'd take and why. Include the strongest reason to choose differently. A detail earns space when it changes what the reader would do, believe, or check. Link the investigation for anyone who needs to go deeper.

## Edit with a light hand

Keep the author's voice and the project's conventions. Read a confusing passage as someone seeing it for the first time. Supply the missing fact, put a condition before the action it governs, or split a sentence where the reader has to backtrack. Leave clear passages alone.

Preserve required headings, literal quotes, identifiers, links, and any text the workflow treats as fixed. If the evidence conflicts with an approved requirement, flag the conflict instead of quietly rewriting the requirement. A request for a draft ends with the draft. Publishing it is a separate action.
