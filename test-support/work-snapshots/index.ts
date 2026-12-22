// Canonical (JCS) snapshots of an invented deck and an invented spreadsheet, as a
// commit stores them. The bytes are written out, so a test that reads them does
// not depend on the code that writes them.
const FIRST_ID = "00000000-0000-4000-8000-000000000000";
const BLOCK_ID = "a0000000-0000-4000-8000-000000000001";

export const SLIDES_SNAPSHOT = `{"documentKind":"slides","schemaVersion":1,"slides":[{"blocks":[{"id":"${BLOCK_ID}","slot":"title","text":"Izmišljeni naslov","type":"heading"}],"id":"${FIRST_ID}","layout":"titleContent"}]}`;

export const SHEET_SNAPSHOT = `{"kind":"spreadsheet","schemaVersion":1,"sheets":[{"cells":{"A1":{"value":4}},"columns":10,"id":"${FIRST_ID}","name":"List1","rows":100}]}`;
