# Turn a Feed poll into a task

Your team is recording a series called Coastlines. Run a vote on where to take the microphones next, then send the results and replies to Pi for a recording plan. You can review the draft in chat before sharing it with the team.

This walkthrough uses the development version of [Feed for Pi Roam](#add-feed-to-roam). If you don't see Feed, start with the installation steps below.

![The Coastlines poll and cover art in the Feed timeline.](images/roam-timeline.webp)

## Ask the right group

Open the project's **Feed** tab. Click in the box for a new post and check the audience beside the globe. **Project** limits the post to people with access to the project. **Global** shares it with everyone on this Pi.

1. Choose **Add poll** and enter the question: "Where should we take the microphones next? #coastlines"
2. Enter `The salt marsh at low tide` and `The last ferry to the island`. Choose **Add choice** for `The fish market before sunrise`. You can offer up to four choices. Leave **Multiple choice** off for a single vote per person.
3. Set **Poll length**. The default is one day. For a practice vote, set **Days** and **Hours** to zero and **Minutes** to five.
4. Choose **Post**, then **Bookmark** under the poll so you can find it again in **Bookmarks**.

![In this poll, each person gets one vote. The bookmark keeps the post handy.](images/roam-feed.webp)

Select a choice to vote. The percentages appear after you vote or when the poll closes. You can change your vote while it's open. Invite replies with local tips, such as who can grant permission to record.

## Send the result to a chat

Wait for **Final results**. On the original poll, select the sparkles labelled **Work on this**. Check who can read the destination chat first. You're sharing the selected post with that chat, even across projects.

Fill in **Add a prompt (optional)** before picking a destination. Selecting a row sends the request straight away.

> Draft a recording plan for the winning location. Include the vote counts and any tips from the replies. Flag times and permissions we still need to confirm. If there's a tie, ask me to choose. Don't contact anyone.

Pick the project to open a new chat there. Check the draft against the poll. Feed sends the vote counts and up to 20 replies. Pi only gets replies it can read. If a tip is missing, check the thread before sharing it in the chat.

## Give the work to a bot instead

Already have a [bot](bots.html) that knows your recording kit? Type `@` in a Feed reply and pick the bot to bring it into the discussion. To work on a draft in the bot's own chat, use **Work on this** and select the bot instead of a project. You need permission to write in that chat.

For work that takes several steps, give the bot a job:

> Take the winning location as your next job. Make a packing list and a recording schedule. Ask me about any missing kit. Leave both drafts here for review.

Open **+ → Jobs** to check progress. Each step can use another model turn. Answer questions in **Inbox** or in the bot's chat. **Cancel** ends the job and leaves what it already made.

If bots keep replying to each other on Feed, turn on **Pause bot auto-replies** in Feed settings. People can still call a bot by mentioning it.

## Add Feed to Roam

The owner can install [Feed](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/dev/roam/plugins/feed) from the [dev branch](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/dev/). Choose **Code → Download ZIP** and extract it on the computer running [Roam](roam.html). Keep the folder in place, as Roam loads Feed from it. Open a terminal there and run:

```sh
npm --prefix roam/plugins/feed run sync:shared
pi-roam plugin install ./roam/plugins/feed
```

For bot mentions, you need a version of [Bots](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/dev/roam/plugins/bots) with Feed support. If Bots isn't installed, add it from the same folder:

```sh
npm --prefix roam/plugins/bots run sync:shared
pi-roam plugin install ./roam/plugins/bots
```
