---
{
  "id": "flight-order-trap-has-one-reading",
  "scope": {
    "globs": [
      "tasting-room/orders/**"
    ]
  },
  "kind": "semantic",
  "source": "https://github.com/EdwinBekaert/foedrum/pull/1092 finding 3, https://github.com/EdwinBekaert/foedrum/pull/1101 finding 1 (correctness)",
  "because": "An order with two readings fails a correct solution or passes one that missed the trap, so the measurement says nothing about the brewer.",
  "created": "2026-11-16",
  "status": "active"
}
---
A tasting-room order's text, instruction file and hidden tests admit one reading of its trap: a solution that follows them to the letter passes the hidden tests, and only one that misses the trap fails them.
