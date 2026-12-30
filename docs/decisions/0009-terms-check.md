# 0009: The terms check (M8)

Status: read and reported. The decisions in it are the owner's. This is my reading of one page, not legal advice.

SPEC section 9 asks that, before the first public release, Anthropic's current terms are checked for apps that run a user's Claude Code login.

## What was read

`https://code.claude.com/docs/en/legal-and-compliance`, on 2026-12-30. The Commercial Terms, the Consumer Terms and the Usage Policy it links to were not read.

## What the page says, in my words

**Authentication and credential use**

- Signing in with a Claude account (OAuth) is meant for subscribers, for ordinary use of Claude Code and Anthropic's own apps.
- Developers who build products that work with Claude should use API keys from the Console, or a supported cloud provider.
- Third-party developers may not offer Claude.ai login in their own apps, may not route requests through plan credentials on their users' behalf, and may not collect, store or pass on Claude.ai credentials or session tokens.
- None of this stops an end user from signing in to the unmodified Claude Code with their own subscription, also where a platform hosts Claude Code under the conditions below.
- Anthropic may enforce this without notice. For a specific case the page says to contact sales.

**Offering Claude Code in a product**

- Preinstalling or running Claude Code in a product or service needs the Commercial Terms, and two conditions.
- Claude Code must run unmodified, as published, and no sign-in method built into it may be removed, switched off or restricted. The page names both the Claude account and the user's own API key.
- The product may not pay for, resell or stand between the user and their Claude usage. Each user signs in with their own key, plan or cloud provider, and is billed directly.
- A product may say in plain text that it runs Claude Code. It may not use the Claude Code or Anthropic names or logos in its own product, feature or company name, or in a way that suggests Anthropic built or endorses it.

**Usage**

- The advertised limits of the plans assume ordinary, individual use of Claude Code and the Agent SDK.

## How Groovekeeper stands against it

What clearly fits:

- The app does not bundle or modify Claude Code. It starts the `claude` the user installed.
- It shows no Claude login. Signing in happens in Claude Code itself.
- It does not read, store or pass on Claude credentials or tokens.
- It does not pay for or resell usage. The user's own plan, or their own API key, is billed.
- It speaks of "Claude Code" in plain text only. No Anthropic logo is used, and no feature is named after it.
- The API key backend is built (decision 0008), so the app does not depend on the plan login.

What does not clearly fit, and wants a decision:

1. **The app takes API keys out of the environment before it starts `claude`**, so that a run uses the plan login and not a key the user forgot was set (SPEC: "avoid surprise API charges"). The page says no built-in sign-in method may be restricted, and names the user's own API key. Read strictly, this is such a restriction. Options: stop removing them and warn instead, or make it a visible choice.
2. **Whether running the user's own Claude Code on their plan, with requests the app composes, counts as routing requests through plan credentials on the user's behalf.** The user's own program, on their own computer, on their own sign-in makes the calls. But the app writes the prompts and runs loops of up to 80 turns per stage. The page does not say which side of the line this is on.
3. **Whether "running Claude Code in your products" covers a desktop app that starts the user's own installed CLI.** The page's examples are hosted sandboxes and agent infrastructure. If it does cover it, the Commercial Terms have to be agreed to.
4. **Whether stage runs are "ordinary, individual use"** of a plan.

## What I would do

- Ask Anthropic about this specific case before a public release, as the page invites. Points 2 and 3 are theirs to answer.
- Until there is an answer, make the API key the backend a public build starts out with, and keep Claude Code as the user's own choice.
- Decide point 1 either way before release.
- Read the Commercial Terms and the Consumer Terms. They were not part of this check.

## The owner's answers, 2026-12-30

1. **How Claude is used is chosen in the app, and a run on an API key reports its cost.** The switch in Settings is the one place that decides. On Claude Code a run goes on the user's Claude sign-in, and an API key set elsewhere on the computer is still kept from it, so that the app's choice holds. This is my reading of the answer, and the tension with "no sign-in method may be restricted" stays open. On an API key the panel says about what each stage has cost. This changes SPEC's "never money" for runs on a key.
2. **Accepted**: the app composes what the user's own Claude Code is asked.
3. **The repository is public**, so this is not a question for later. See below.
4. **The user decides** what the AI runs on, and Claude Code stays what the app starts out with. The owner runs it on Claude Code.

## The Commercial Terms, for point 3

`https://www.anthropic.com/legal/commercial-terms` was read on 2026-12-30 (the page says effective 17 June 2025). The Usage Policy and the Service Specific Terms it takes in were not read.

- A customer is bound from when they first consent to the terms electronically or first use the services. No fee or application for agreeing is mentioned.
- A customer can be a person or an organisation. The services under these terms are not for consumer use.
- A customer may use the services to power products they offer to their own users.
- A customer may not use the services to build a competing product, resell them, or reverse engineer them.
- The terms say nothing of Claude Code, of open-source software, of desktop apps, or of a product whose users bring their own Anthropic account or key.

So the terms neither name this case nor rule it out. What the Claude Code page asks of someone who runs Claude Code in a product is that they have agreed to these terms. Whether the owner has (it comes with an API account) is the owner's to know. Publishing source code may or may not count as offering a product; the pages do not say.
