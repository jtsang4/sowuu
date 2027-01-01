# What must never happen

A question can lead to something that reaches others, cannot be undone, or costs money. Each line has a test with
the same words in one of the files `consent-*.test.ts`, `answer*.test.ts`, or `rules.test.ts`.

| Never                       | What prevents it                                                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| done twice                  | It is marked as begun before it begins, and the server decides who did that first. What was begun and has no end is never begun again by itself |
| done on two devices         | The same mark. Synced questions wait for the server, even after disconnecting                                                                   |
| done after "wait"           | An answer received before work begins takes consent back. An unsynced answer cannot stop another device                                         |
| done differently than shown | What was agreed is a copy with a code of everything that was shown. The script and the content that it names must be the same versions          |
| done after its end          | The moment is checked when somebody agrees, and again right before it begins                                                                    |
| done by an edit of a file   | The agreement has to be the direct successor of the version shown, with the name of who agreed                                                  |
| done because of a sentence  | “Do it” or a trusted agent reporting explicit consent with agree.ts. A sentence through answer.ts never agrees                                  |
| an answer is lost           | Each one is a file of its own. One that comes too late is refused aloud, or leads to another look                                               |
