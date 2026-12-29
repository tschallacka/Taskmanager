---
title: Teams and workspaces
summary: What a team is, how it differs from your personal workspace, and what the open workspace decides
requires: staff
topics: team, workspace, personal workspace, switch, switcher, organisation, organization
order: 10
---

Taskmanager has two kinds of workspace: your **personal workspace** and **teams**. A workspace says who may open its
boards. You see and open every board you have access to at any time, in whichever workspace it is.

## Personal workspace

Your personal workspace is yours alone. The boards you make there are visible only to you. It has no members, no
join code and no customers, and a new board there always starts with the built-in columns (Backlog, To do,
Verify, Done).

## A team

A team is a workspace shared by several people. Everyone in the team can open **every board of the team**, and
a board made in the team belongs to the team, not to the person who made it.

A team has:

- **Members**, each an owner, an admin or a member. See [Members and roles](/help/team/members-and-roles).
- A **join code** that lets other people in. See [Create or join a team](/help/team/create-or-join-a-team).
- **Customers**, the outside parties you share boards with. See
  [Customers and contacts](/help/team/customers-and-contacts).
- **Projects**, the columns a new board starts with (the section was called Board defaults). See [Board defaults](/help/team/board-defaults).
- Rules and Crews, which have their own sections on the Team page.

## Boards of every workspace

The sidebar lists all your boards, under the workspace each one is in. Click a workspace's name to fold its boards
away. With one workspace there are no headings. A link to a board opens it, whichever workspace is open.

## The open workspace

One workspace is the open one. It decides:

- whose **Goals**, **Portfolios**, **Customers** and **Team** page you see;
- where a new project goes, unless you pick another workspace in the new-project form;
- which boards come first in the sidebar.

To open another one:

1. Click the workspace button at the bottom of the sidebar, above your name. It shows the name of the open workspace, with a
   **Team** badge when it is a team.
2. Pick **Personal Workspace**, or one of your teams under **Your Teams**.

If you have a board of another workspace on screen, the most recent board of the one you picked opens.

The same menu has the other team entries:

| Menu item | What it does |
|---|---|
| **Create Team** | Starts a new team. Only shown to people who are allowed to create teams. |
| **Join a team with a code** | Joins an existing team. |
| **Customers** | Opens the customers of the active team. Only shown while a team is active. |
| **Team** | Opens the Team page. Only shown while a team is active. |

If you are not allowed to create teams, the menu says "Teams are created by an admin" and offers the join link
instead of **Create Team**.

## The Team page

Open **Team** from the workspace menu. It has a section for each part of the team:

- **General**: the team name, the join code, **Leave Team**, and (for owners) **Delete Team**.
- **Members**: who is in the team and their roles.
- **Customers**: the team's customers.
- **Board defaults**: the starting columns of a new board.
- **Rules** and **Crews**: automation and agent crews for the team.
- **Keys**: only shown to owners and admins.

If you are in your personal workspace, the Team page only says so and asks you to pick a team first.

## Easy to get wrong

- **A board belongs to the workspace it was made in.** Your team does not see a board made in your personal workspace.
  There is no control for moving a board between workspaces.
- **The open workspace is a setting of your sign-in**, not of a board. If a board you expect is missing, you do not
  have access to it, or its workspace is folded in the sidebar.
- **Everyone in the team sees every team board.** Team members have no per-board list. To show a board to someone
  outside the team, invite them as a guest (see [Share a board with guests](/help/basics/share-with-guests)) or use a
  [customer](/help/team/customers-and-contacts).

<!-- requires: team-admin -->
## Rules and keys

As an owner or admin you also manage the team's automation and agent access:
[Team rules](/help/team/rules) run on every board of the team, and [Team keys for agents](/help/team/keys) let an
agent work in the team.
<!-- /requires -->
