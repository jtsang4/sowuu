import { defineTypes } from "@sowuu/sdk";

// What everyone can do with the content, on every device. It cannot use files, programs, or logins.
export default defineTypes((ctx) => {
  ctx.type({ id: "{{id}}", title: "{{title}}" });
});
