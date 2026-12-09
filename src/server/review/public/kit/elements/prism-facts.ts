// prism-facts: a short list of facts, each a term beside its value in two columns, such as the details of the session that asked, in light DOM.
import { Base } from "./base.js";

export class PrismFacts extends Base {
  static tag = "prism-facts";
  static catalog = {
    purpose: "A short list of facts, such as the details of the session that asked a question: each dt term sits beside its dd value in two columns, the term in quiet small text and the value in body text, and a value that is too long wraps inside the list.",
    options: [
      { name: "dt", values: ["text"], default: "", description: "A term, followed by the dd that holds its value." },
      { name: "dd", values: ["text", "prism-time"], default: "", description: "The value of the term before it, which may hold inline elements such as a prism-time." }
    ],
    states: ["default", "long-value"],
    keyboard: ["A list of facts takes no keys; links inside a value take their own."]
  };
}
