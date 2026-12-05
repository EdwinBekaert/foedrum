// The XML reader the report readers share: elements, attributes, text and CDATA, character and
// entity references, and what it refuses (a bare &, a DOCTYPE subset, a malformed or too deep
// document). Pure; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Element, elements, NotXml, readXml, textOf } from '../../src/formats/xml.ts';

/** Asserts that `text` is refused as not XML, with a message that matches `why`. */
const refuses = (text: string, why: RegExp): void => {
  assert.throws(
    () => readXml(text),
    (error) => error instanceof NotXml && why.test(error.message),
  );
};

const attributesOf = (element: Element) => [...element.attributes];

describe('readXml', () => {
  describe('what it reads', () => {
    it('reads the root element with its attributes, in either kind of quotes', () => {
      const root = readXml(`<suite name="all" kind='say "hi"'/>`);
      assert.equal(root.name, 'suite');
      assert.deepEqual(attributesOf(root), [
        ['name', 'all'],
        ['kind', 'say "hi"'],
      ]);
      assert.deepEqual(root.children, []);
    });

    it('allows spaces around the = of an attribute and before the end of a tag', () => {
      const root = readXml('<a  b = "1"\n   c=\'2\' />');
      assert.deepEqual(attributesOf(root), [
        ['b', '1'],
        ['c', '2'],
      ]);
    });

    it('reads nested elements and the text between them, whitespace included', () => {
      const root = readXml('<a>\n <b x="1"/>\n <c>text</c>\n</a>');
      assert.deepEqual(
        root.children.map((child) => (typeof child === 'string' ? child : child.name)),
        ['\n ', 'b', '\n ', 'c', '\n'],
      );
      const [, b, , c] = root.children;
      assert.deepEqual(attributesOf(b as Element), [['x', '1']]);
      assert.deepEqual((c as Element).children, ['text']);
    });

    it('skips the XML declaration, comments and a DOCTYPE without a subset', () => {
      const root = readXml(
        '<?xml version="1.0" encoding="utf-8"?>\n<!-- first -->\n<!DOCTYPE a>\n<a>x<!-- inside -->y</a>\n<!-- last -->\n',
      );
      assert.equal(root.name, 'a');
      assert.equal(textOf(root), 'xy');
    });

    it('reads CDATA as it is, never decoded, apart from the text around it', () => {
      const root = readXml('<a>1 &lt; <![CDATA[<b>&amp;</b>]]> 2</a>');
      assert.deepEqual(root.children, ['1 < ', '<b>&amp;</b>', ' 2']);
    });

    it('names an element and an attribute with a colon, a dot and a dash', () => {
      const root = readXml('<ns:a.b-c x:y-z="1"/>');
      assert.equal(root.name, 'ns:a.b-c');
      assert.deepEqual(attributesOf(root), [['x:y-z', '1']]);
    });

    it('does not mind a byte order mark before the root, which the JUnit and Cobertura readers strip anyway', () => {
      assert.equal(readXml(`${String.fromCodePoint(0xfeff)}<a/>`).name, 'a');
    });
  });

  describe('entities and character references', () => {
    it('decodes the five named entities in text and in attributes', () => {
      const root = readXml('<a v="&lt;&gt;&amp;&quot;&apos;">&lt;&gt;&amp;&quot;&apos;</a>');
      assert.deepEqual(attributesOf(root), [['v', '<>&"\'']]);
      assert.deepEqual(root.children, ['<>&"\'']);
    });

    it('decodes decimal and hexadecimal character references', () => {
      assert.deepEqual(readXml('<a>&#65;&#x42;&#x1F600;</a>').children, ['AB\u{1F600}']);
    });

    it('decodes once: an escaped entity stays text', () => {
      assert.deepEqual(readXml('<a>&amp;lt;</a>').children, ['&lt;']);
    });

    it('refuses a bare &', () => {
      refuses('<a>fish & chips</a>', /a bare &/);
      refuses('<a>&amp</a>', /a bare &/);
      refuses('<a b="x & y"/>', /a bare &/);
    });

    it('refuses an entity it does not follow, such as one a DOCTYPE would define', () => {
      refuses('<a>&nbsp;</a>', /the entity &nbsp;/);
      refuses('<a>&;</a>', /the entity &;/);
    });

    it('refuses a character reference that is no number, or past the last code point', () => {
      refuses('<a>&#xZZ;</a>', /the entity/);
      refuses('<a>&#12a;</a>', /the entity/);
      refuses('<a>&#x110000;</a>', /the entity/);
      refuses('<a>&#1114112;</a>', /the entity/);
    });

    it('accepts the last code point', () => {
      assert.deepEqual(readXml('<a>&#x10FFFF;</a>').children, ['\u{10FFFF}']);
    });
  });

  describe('what it refuses', () => {
    it('refuses a DOCTYPE with an internal subset, even one with no entity in it', () => {
      refuses('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>', /a DOCTYPE/);
      refuses('<!DOCTYPE a []><a/>', /a DOCTYPE/);
    });

    it('refuses a closing tag that closes nothing or another element', () => {
      refuses('<a></b>', /a stray <\/b>/);
      refuses('<a/></a>', /a stray <\/a>/);
      refuses('<a><b></a></b>', /a stray <\/a>/);
      refuses('</a>', /a stray <\/a>/);
    });

    it('refuses a closing tag with no end, or none at all', () => {
      refuses('<a></a', /an unclosed <\/a/);
      refuses('<a></>', /^a closing tag with no name: <\/>$/);
    });

    it('refuses an element that is never closed', () => {
      refuses('<a>', /an unclosed <a>/);
      refuses('<a><b></b>', /an unclosed <a>/);
    });

    it('refuses a start tag that never ends, or an attribute it cannot read', () => {
      refuses('<a b="1"', /an unclosed <a/);
      refuses('<a b=1/>', /an unclosed <a/);
      refuses('<a b="1" b/>', /an unclosed <a/);
      refuses('<a b="<"/>', /an unclosed <a/);
    });

    it('refuses a < that starts no element', () => {
      refuses('<a>1 < 2</a>', /a < that starts no element/);
      refuses('< a/>', /a < that starts no element/);
    });

    it('refuses a second root element', () => {
      refuses('<a/><b/>', /a second root element/);
      refuses('<a></a><a></a>', /a second root element/);
    });

    it('refuses text or CDATA outside the root element', () => {
      refuses('x<a/>', /text outside the root element/);
      refuses('<a/>x', /text outside the root element/);
      refuses('<![CDATA[x]]><a/>', /CDATA outside the root element/);
    });

    it('refuses a document without a root element', () => {
      refuses('', /no root element/);
      refuses('  \n', /no root element/);
      refuses('<?xml version="1.0"?><!-- nothing -->', /no root element/);
    });

    it('refuses a declaration, a comment, a CDATA section or a DOCTYPE that never ends', () => {
      refuses('<?xml version="1.0"<a/>', /no \?>/);
      refuses('<a><!-- never</a>', /no -->/);
      refuses('<a><![CDATA[never</a>', /no \]\]>/);
      refuses('<!DOCTYPE a', /no >/);
    });

    it('reads up to 256 nested elements and refuses 257, before a reader can overflow the stack', () => {
      const nested = (depth: number) => '<a>'.repeat(depth) + '</a>'.repeat(depth);
      assert.equal(readXml(nested(256)).name, 'a');
      refuses(nested(257), /nested deeper than 256 elements/);
    });

    it('refuses a depth far past the limit without recursing', () => {
      refuses('<a>'.repeat(100_000), /nested deeper than 256 elements/);
    });
  });
});

describe('elements', () => {
  it('lists the child elements in order, without the text between them', () => {
    const root = readXml('<a>x<b/>y<c/><![CDATA[z]]></a>');
    assert.deepEqual(
      elements(root).map(({ name }) => name),
      ['b', 'c'],
    );
  });

  it('lists nothing for an element with only text', () => {
    assert.deepEqual(elements(readXml('<a>text</a>')), []);
  });
});

describe('textOf', () => {
  it('joins the text of an element and of its children, CDATA included, in order', () => {
    const root = readXml('<a>1<b>2<c>3</c><![CDATA[<4>]]></b>5</a>');
    assert.equal(textOf(root), '123<4>5');
  });

  it('is empty for an element with no text', () => {
    assert.equal(textOf(readXml('<a><b/></a>')), '');
  });
});
