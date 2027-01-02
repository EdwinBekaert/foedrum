// A text a session reads, split by its nonce tags into the data and what stands outside them.

/** The tags of `text`, what they hold, and `text` without them. */
export const tagged = (text: string) => {
  const region = /<(untrusted-input-[0-9a-f]{16,})\b[^>]*>\n[\s\S]*?\n<\/\1>/g;
  const regions = [...text.matchAll(region)];
  return {
    tags: [...new Set(regions.map(([, tag]) => tag ?? ''))],
    inside: regions.map(([found]) => found).join('\n'),
    outside: text.replace(region, ''),
  };
};
