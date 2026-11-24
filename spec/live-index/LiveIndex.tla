------------------------------ MODULE LiveIndex ------------------------------
(***************************************************************************)
(* How the extension keeps its page index in step with the notes folder   *)
(* while a person edits, creates, deletes and renames files.              *)
(* Code: vs-code-extension/src/LiveIndexQueue.ts and the handlers in      *)
(* src/extension.ts for onDidChangeTextDocument (debounced),               *)
(* onDidCreateFiles, onDidDeleteFiles and onDidRenameFiles.                *)
(*                                                                         *)
(* A change to an open document starts (or restarts) that file's 500 ms  *)
(* timer. When it fires, the job asks whether the file exists (Fire), and *)
(* after that answer indexes the buffer (Apply). Create indexes the new   *)
(* file. Delete removes the page and cancels the file's job. Rename does  *)
(* both and indexes the new path. Unsaved text that moves with a rename,  *)
(* which VS Code reports as a change of the new document, is folded into  *)
(* that step: the smoke suite (test-vscode) checks it in VS Code.          *)
(* An editor with unsaved text outlives its deleted file, so text can be  *)
(* typed into a file that is gone.                                         *)
(*                                                                         *)
(* Each handler runs to completion on the extension host's one thread, so *)
(* each is one step; the job is two, with an await between them.           *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Paths,            \* the file paths a run may use
    MaxVersion,       \* how many edits a run may make to one path
    TimerPerFile,     \* each file has its own timer (FALSE: one timer, which a later edit takes over)
    TimerChecksFile,  \* the job skips a document whose file is gone
    CancelOnRemove,   \* deleting or renaming a file cancels its job
    RenameIndexesNew  \* rename indexes the file at its new path

Gone == MaxVersion + 1  \* "no page" in the index

VARIABLES
    disk,    \* the markdown files in the notes folder
    buffer,  \* the version of each path's text
    index,   \* the version of each page in the index, or Gone
    timers,  \* the paths with a pending timer
    jobs     \* the paths whose job has seen that the file exists and will index it

vars == <<disk, buffer, index, timers, jobs>>

TypeOK ==
    /\ disk \subseteq Paths
    /\ buffer \in [Paths -> 0..MaxVersion]
    /\ index \in [Paths -> 0..Gone]
    /\ timers \subseteq Paths
    /\ jobs \subseteq Paths

Init ==
    /\ disk = {}
    /\ buffer = [p \in Paths |-> 0]
    /\ index = [p \in Paths |-> Gone]
    /\ timers = {}
    /\ jobs = {}

Start(p) == IF TimerPerFile THEN timers \cup {p} ELSE {p}

\* A new file appears (from the explorer, a command or another program): indexed.
Create(p) ==
    /\ p \notin disk
    /\ disk' = disk \cup {p}
    /\ index' = [index EXCEPT ![p] = buffer[p]]
    /\ UNCHANGED <<buffer, timers, jobs>>

\* Typing in an editor, whose file may have been deleted under it.
Edit(p) ==
    /\ buffer[p] < MaxVersion
    /\ buffer' = [buffer EXCEPT ![p] = @ + 1]
    /\ timers' = Start(p)
    /\ UNCHANGED <<disk, index, jobs>>

\* The timer fires: the job asks whether the file exists.
Fire(p) ==
    /\ p \in timers
    /\ timers' = timers \ {p}
    /\ jobs' = IF TimerChecksFile /\ p \notin disk THEN jobs ELSE jobs \cup {p}
    /\ UNCHANGED <<disk, buffer, index>>

\* The answer has come and the job was not cancelled: it indexes the buffer as it is now.
Apply(p) ==
    /\ p \in jobs
    /\ jobs' = jobs \ {p}
    /\ index' = [index EXCEPT ![p] = buffer[p]]
    /\ UNCHANGED <<disk, buffer, timers>>

Drop(set, p) == IF CancelOnRemove THEN set \ {p} ELSE set

Delete(p) ==
    /\ p \in disk
    /\ disk' = disk \ {p}
    /\ index' = [index EXCEPT ![p] = Gone]
    /\ timers' = Drop(timers, p)
    /\ jobs' = Drop(jobs, p)
    /\ UNCHANGED buffer

Rename(p, q) ==
    /\ p \in disk /\ q \notin disk
    /\ disk' = (disk \ {p}) \cup {q}
    /\ buffer' = [buffer EXCEPT ![q] = buffer[p]]
    /\ index' = [index EXCEPT ![p] = Gone, ![q] = IF RenameIndexesNew THEN buffer[p] ELSE Gone]
    /\ timers' = Drop(timers, p)
    /\ jobs' = Drop(jobs, p)

Next ==
    \/ \E p \in Paths : Create(p) \/ Edit(p) \/ Fire(p) \/ Apply(p) \/ Delete(p)
    \/ \E p, q \in Paths : Rename(p, q)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
Quiescent == timers = {} /\ jobs = {}

\* Once nothing is pending, every file in the folder has a page.
EveryFileIndexed == Quiescent => \A p \in disk : index[p] # Gone

\* Once nothing is pending, every page in the index has a file: no deleted or renamed-away page
\* comes back to autocomplete, backlinks or search.
NoGhostPage == Quiescent => \A p \in Paths : index[p] # Gone => p \in disk

\* Once nothing is pending, every page holds its file's latest text, whichever files were edited together.
IndexIsFresh == Quiescent => \A p \in disk : index[p] # Gone => index[p] = buffer[p]
=============================================================================
