# Product principles

What we think makes this a good extension. For how it is built, see [design.md](design.md).

The extension makes reviewing changes easier, without being something that developers have to think
about. It is there when they need it, and they do not notice it when they don't.

Check every decision against these principles. When a decision goes against one, change it, or write
down in the [design decisions](design.md#design-decisions) why it is worth it. The principles do not
mention features, so that they stay true when features change.

1. **Nothing to learn.** Someone who knows VS Code and Git can use it right away, because it looks and works
   as they expect. Only something optional may need explanation, and it explains itself where it is used.
   *Can someone use this correctly the first time, without documentation?*
2. **Fit in with how people work.** Do not impose a workflow or an order. People use what helps them, and
   can ignore the rest.
   *Does someone who does not use this notice nothing of it?*
3. **Do not interrupt.** Show information where it is relevant, and only when it matters. Only ask for
   attention because of something the user just did.
   *Would this ever appear while the user is doing something else?*
4. **Be fast.** Waiting is also getting in the way. Do not make the user wait, however much there is to
   review, and do not slow down their other tools.
   *Does the user ever have to wait for this?*
5. **Work it out instead of asking.** Choose what is right for most people, and make it easy to choose
   something else.
   *Can we already know the answer?*
6. **Leave the user's work alone.** Only change or remove something when the user asks for it. Their work
   does not leave their computer unless they choose to share it.
   *Is it safe to try this without thinking?*
7. **Be right, or say so.** People rely on what they see here. When something is not certain or did not work,
   say so instead of guessing.
   *Could someone draw the wrong conclusion from this?*
8. **Stay small.** Do one thing: help to review changes. Leave the rest to the tools that already do it well.
   Removing something is also an improvement.
   *Would most users miss this if it were not there?*

When principles conflict, the user's work and trust come first (6 and 7). After that, less is better:
something that is missing is a smaller problem than something that gets in the way.
