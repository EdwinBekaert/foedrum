# 2120. The sizing lens asks for no merge of pieces near the aim when the work is past the most

Date: 2026-12-22 · Status: Accepted · Amends [2116](2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md) (which entries of a plan the sizing lens calls cut too fine)

## Context
[2116](2116-a-plan-aims-at-the-brewery-s-sub-order-size-and-keeps-an-order-whole-up-to-its-most.md) has the Brewmaster split work past the most into sub-orders near the aim, and the sizing lens report any two entries in one repository that together fit under the most.
With the defaults, an aim of 1,500 and a most of 2,500, the two rules contradict each other: work of 3,600 lines cut into three pieces of 1,200 is what the Brewmaster is told to make, and the lens asked to merge two of them (#2120).

## Decision
The sizing lens judges "cut too fine" by the sum of the plan's entries in one repository.
- **An entry that truly needs another way of building is left out of the sum.** That is a change under `.claude/`, or work no test can show that is bigger than the order's own change. Keeping it apart is no finding, as before, and its size does not hide a needless split of the rest.
- **A sum under the most: two or more entries are cut too fine**, and the lens proposes the merge, as 2116 has it.
- **A sum past the most: the work had to be split, and pieces near the aim are no finding**, even when two of them would fit under the most together. The lens proposes a merge only for a piece far below the aim, less than about half of it, and only into an entry that stays under the most with it.
- **Entries that cannot be tested apart are reported whatever the sum.**

A finding of either kind stays `major`, and an entry past the most is reported as before.

## Consequences
- The Brewmaster's split and the lens agree: three pieces of 1,200 pass, pieces of 1,500, 1,500 and 300 still get the 300 merged, and two pieces of 1,000 still become one.
- Two pieces of 1,200 beside one of 200 under `.claude/` still become one and the piece apart, since the 200 is not counted.
- The rule is text in `defaults/lenses/plan/sizing.md` that a model follows; no code checks the sum.
- A Brewery with its own `lenses/plan/sizing.md` keeps its own text: it takes the new "Cut too fine" rule from `defaults/lenses/plan/sizing.md` by hand.

## Alternatives considered
- **Count every entry in the sum.** An entry that must stay apart then pushes the sum past the most, and two pieces that fit in one batch pass unseen: tried on 1,200, 1,200 and 200 under `.claude/`, the lens asked for no merge in 3 of 3 runs, and with the entry left out it did in 3 of 3.
- **No merge at all past the most.** A small leftover piece would then keep a batch of its own.
