# Design a solution

Use this for a proposal that changes a command, an interface, a concept, or the structure of the system. A contained
fix does not need it.

1. **Start from the result, then read the code.** Write down who uses it, what they see, and what they do, as if
   nothing existed yet. Then compare that with the code. What exists decides how to get there, not where to go.
   _Would this part be here if we began today?_

2. **Separate a guarantee from its form.** A guarantee is what has to stay true, such as that two devices never take
   the same task. Its form is the command, the name, or the entry point that gives access to it. Hold on to a
   guarantee, even when the user suggests otherwise, and say why. A form can always go.
   _Does my reason for keeping this support the guarantee, or only the form?_

3. **Look at it as somebody without background.** Go through the proposal with only what its user gets to see: no
   source code, and nothing from this conversation. When a concept needs an explanation, or the user is confused by
   it, change the design before you improve the explanation.
   _What would they have to guess?_

4. **Use what people already know.** File paths, common ways to write options, and patterns that the system has
   already come before anything new. Every new concept, notation, or convention needs a reason why none of these will do.
   _Where have they seen this before?_

5. **Find the principle behind feedback.** Say in one sentence what the objection is really about, and check the whole
   proposal against it, not only the part that was named. Say what stays as it is, so that a correction does not throw
   away what was right. If the feedback can mean two things that lead to different designs, ask first. When the same
   place needs a second patch, question the premise.
   _What else in this proposal has the same problem?_

6. **Constraints need evidence.** Before you design around "this has to stay compatible", "somebody uses this", or
   "this will be slow", look it up or measure it. Otherwise call it an assumption.
   _How do I know?_
