------------------------------ MODULE LiveIndex ------------------------------
(***************************************************************************)
(* How the extension keeps its page index in step with the notes folder   *)
(* while a person edits, creates, deletes and renames files.              *)
(* Code: vs-code-extension/src/extension.ts, the handlers for             *)
(* onDidChangeTextDocument (debounced), onDidCreateFiles,                  *)
(* onDidDeleteFiles and onDidRenameFiles.                                  *)
(*                                                                         *)
(* A change to an open document starts (or restarts) one shared 500 ms   *)
(* timer, which then indexes that document's buffer under the path it had *)
(* when it was edited. Create indexes the new file. Delete removes the    *)
(* page. Rename removes the old page and indexes the new one. Each        *)
(* handler runs to completion on the extension host's one thread, so each *)
(* is one step here; only the timer is separate from the edit that set it.*)
(*                                                                         *)
(* TimerChecksFile is a proposed fix, not the code: when the timer fires  *)
(* it indexes the document only if its file still exists.                 *)
(***************************************************************************)
EXTENDS FiniteSets

CONSTANTS
    Paths,            \* the file paths a run may use
    TimerChecksFile,  \* the timer skips a document whose file is gone (as built: FALSE)
    RenameIndexesNew  \* rename indexes the file at its new path (as built: TRUE)

None == "none"

VARIABLES
    disk,    \* the markdown files in the notes folder
    index,   \* the pages in the index, by path
    timer    \* the path whose buffer the pending debounce timer will index, or None

vars == <<disk, index, timer>>

TypeOK ==
    /\ disk \subseteq Paths
    /\ index \subseteq Paths
    /\ timer \in Paths \cup {None}

Init ==
    /\ disk = {}
    /\ index = {}
    /\ timer = None

\* A new file appears (from the explorer, a command or another program): indexed.
Create(p) ==
    /\ p \notin disk
    /\ disk' = disk \cup {p}
    /\ index' = index \cup {p}
    /\ UNCHANGED timer

\* Typing in an open file: restart the shared timer for this document.
Edit(p) ==
    /\ p \in disk
    /\ timer' = p
    /\ UNCHANGED <<disk, index>>

\* The debounce timer fires and indexes the buffer it was set for, under that path.
Fire ==
    /\ timer # None
    /\ index' = IF TimerChecksFile /\ timer \notin disk THEN index ELSE index \cup {timer}
    /\ timer' = None
    /\ UNCHANGED disk

Delete(p) ==
    /\ p \in disk
    /\ disk' = disk \ {p}
    /\ index' = index \ {p}
    /\ UNCHANGED timer

Rename(p, q) ==
    /\ p \in disk /\ q \notin disk
    /\ disk' = (disk \ {p}) \cup {q}
    /\ index' = IF RenameIndexesNew THEN (index \ {p}) \cup {q} ELSE index \ {p}
    /\ UNCHANGED timer

Next ==
    \/ \E p \in Paths : Create(p) \/ Edit(p) \/ Delete(p)
    \/ \E p, q \in Paths : Rename(p, q)
    \/ Fire

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
Quiescent == timer = None

\* Once nothing is pending, every file in the folder has a page.
EveryFileIndexed == Quiescent => disk \subseteq index

\* Once nothing is pending, every page in the index has a file: no deleted or renamed-away page
\* comes back to autocomplete, backlinks or search.
NoGhostPage == Quiescent => index \subseteq disk
=============================================================================
