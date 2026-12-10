# 1190c. A guidance line is spliced into the recipe text as one string

Date: 2026-12-10 · Status: Accepted

## Context
A later change writes an accepted guidance line, a model's text, into a recipe file (ADR 1190).
The recipe files are JSONC with comments that explain them, and a later batch runs what they say.
A line written as pasted text could end its string, open a comment or add a member, such as a check command.
Parsing the file and printing it again would drop every comment.

## Decision
- **`editGuidance(text, field, line)`** in `src/engine/guidance-edit.ts` is a pure function that returns the recipe text with `line` as the value of `guidance.<field>`.
- **The text is spliced, not printed again.** The value of a field that is there is replaced; a missing field, or a missing guidance object, is added as the first member of its object, so no comment, line or member after it moves or changes. The line breaks of the file and its leading byte order mark are kept.
- **The line goes in as `JSON.stringify(line)`**, one string value, so a quote, a backslash, a comma, a brace or a comment opener in it stays inside the string.
- **The line meets the rule of the schema that loads the recipe** (`RecipeGuidance`, ADR 0375): not empty, one line, at most 300 characters. The length is also counted in UTF-16 units, which the schema does not, so a written file always loads. A field that is not one of the three, text that is not JSONC, a text that is not an object and a guidance that is not an object are each refused, naming what is wrong.

## Consequences
- The function has no caller yet; nothing changes for a Brewery until one uses it.
- Fields added one by one end in the reverse of the order they were added in.
- The result is not checked against the whole recipe schema: a guidance object with one field does not satisfy `RecipeGuidance` until the other two are written.

## Alternatives considered
- **Parse, change and print the recipe again:** it drops the comments of the file.
- **Add a field after the last member of its object:** the comma then goes before a comment that ends the last member's line, which changes a line that has no reason to change.
