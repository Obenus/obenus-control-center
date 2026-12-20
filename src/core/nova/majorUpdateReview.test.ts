import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { majorUpdateReview } from "./majorUpdateReview";

describe("majorUpdateReview", () => {
    it("avisa en el salto de n8n 2 a 3", () => {
        const note = majorUpdateReview("n8n", "2.50.14", "3.6.6");
        assert.ok(note);
        assert.match(note, /n8n 2 a 3/);
        assert.match(note, /backup/);
    });

    it("no avisa en un parche de la misma major", () => {
        assert.equal(majorUpdateReview("n8n", "3.6.6", "3.6.8"), null);
        assert.equal(majorUpdateReview("glpi", "11.0.13", "11.0.14"), null);
    });

    it("avisa en el salto de GLPI 11 a 12", () => {
        const note = majorUpdateReview("glpi", "11.0.14", "12.0.3");
        assert.ok(note);
        assert.match(note, /plugins/);
    });
});
