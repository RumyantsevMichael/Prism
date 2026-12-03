// Generated from src/server/conservation/conservation-schema.mts by scripts/native-build/compile.mjs.
const textField = { type: "string", minLength: 1, maxLength: 8192 };
const hashField = { type: "string", pattern: "^[a-f0-9]{64}$" };
const objectSchema = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const arraySchema = (items, maxItems = 100) => ({ type: "array", items, maxItems });
const selectorSchema = { oneOf: [
  textField,
  objectSchema({ type: { enum: ["symbol", "heading", "text", "json-pointer", "yaml-key"] }, value: textField }),
  objectSchema({ type: { const: "span" }, start: { type: "integer", minimum: 0 }, end: { type: "integer", minimum: 1 }, sourceHash: hashField })
] };
const referenceSchema = objectSchema({ path: textField, selector: selectorSchema }, ["path"]);
const justificationSchema = objectSchema({ dimensions: arraySchema(textField), conceptIds: arraySchema(textField), requirements: arraySchema(referenceSchema), reason: textField });
export {
  arraySchema,
  hashField,
  justificationSchema,
  objectSchema,
  referenceSchema,
  selectorSchema,
  textField
};
