// The characters that can hide, reorder or join the text a reader sees, in
// one list for every place RedLog writes recorded or imported text for a
// person to read: the Markdown exports (markdown-text.ts) and the strings a
// bundle import shows (bundle-import/sanitize.ts).
//
//   bidi          U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069
//   separators    U+2028, U+2029
//   invisible     U+00AD soft hyphen, U+034F combining grapheme joiner,
//                 U+115F, U+1160, U+3164, U+FFA0 Hangul fillers, U+17B4,
//                 U+17B5 Khmer inherent vowels, U+180E Mongolian vowel
//                 separator, U+200B-U+200D zero-width space and joiners,
//                 U+2060-U+2064 word joiner and invisible operators, U+2800
//                 braille blank, U+FEFF byte-order mark
//   selectors     U+FE00-U+FE0F, U+E0100-U+E01EF variation selectors
//   tags          U+E0000-U+E007F the tag block
//
// No imports: the two layers that use it share nothing else.

/** One of the characters above. Global: use it with `replace`, never `test`. */
export const HIDDEN_CHARACTERS = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu
