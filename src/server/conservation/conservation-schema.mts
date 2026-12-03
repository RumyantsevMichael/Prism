export const textField = { type: "string", minLength: 1, maxLength: 8192 };
export const hashField = { type: "string", pattern: "^[a-f0-9]{64}$" };
import type { Schema } from "../workflow/artifact-schema.mjs";

export const objectSchema = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema => ({ type: "object", properties, required, additionalProperties: false });
export const arraySchema = (items: Schema, maxItems = 100): Schema => ({ type: "array", items, maxItems });
// The references and growth justifications of the assessments that review records kept from before change maps were retired.
export const selectorSchema = { oneOf: [textField,
  objectSchema({ type: { enum: ["symbol", "heading", "text", "json-pointer", "yaml-key"] }, value: textField }),
  objectSchema({ type: { const: "span" }, start: { type: "integer", minimum: 0 }, end: { type: "integer", minimum: 1 }, sourceHash: hashField })
] };
export const referenceSchema = objectSchema({ path: textField, selector: selectorSchema }, ["path"]);
export const justificationSchema = objectSchema({ dimensions: arraySchema(textField), conceptIds: arraySchema(textField), requirements: arraySchema(referenceSchema), reason: textField });
