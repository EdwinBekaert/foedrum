# Recorded LCOV of three runs of one module

What node's `lcov` reporter printed for `sign.ts` when its paths were taken in separate runs
(`positive`, `other`) and in one run (`both`). A run's `BRDA` list leaves out a block that ran as
often as the code around it, so two runs of one module list different branches.

To record them again, write these files in `.foedrum/tmp/capture/`.

`sign.ts`:

```ts
export function sign(value: number): string {
  return value > 0
    ? 'positive'
    : 'other';
}

export function parity(value: number): string {
  return value % 2 === 0
    ? 'even'
    : 'odd';
}
```

Each test file imports from `./sign.ts` and holds one `test` that makes these calls:

| test file        | calls                              |
| ---------------- | ---------------------------------- |
| `first.test.ts`  | `sign(1)`                          |
| `second.test.ts` | `sign(-1)`, `parity(2)`            |
| `both.test.ts`   | `sign(1)`, `sign(-1)`, `parity(2)` |

Run each from the repository root, and keep its output as `positive.lcov.info`,
`other.lcov.info` and `both.lcov.info`:

```sh
node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=stdout .foedrum/tmp/capture/first.test.ts
```
