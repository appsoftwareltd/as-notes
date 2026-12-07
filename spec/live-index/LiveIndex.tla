------------------------------ MODULE LiveIndex ------------------------------
(***************************************************************************)
(* How the extension keeps its page index in step with the notes folder   *)
(* while a person edits, creates, saves, deletes and renames files.       *)
(* Code, in vs-code-extension/src:                                         *)
(*   LiveIndexQueue.ts    the timers, and the jobs it holds and releases   *)
(*   IndexLiveBuffer.ts   the job that indexes an edited document          *)
(*   IndexScanner.ts      disk reads, removals and the scan                *)
(*   WikilinkRenameTracker.ts  the two gates that put a job off            *)
(*   extension.ts         the handlers for onDidCreateFiles,               *)
(*                        onDidSaveTextDocument, onDidDeleteFiles and      *)
(*                        onDidRenameFiles                                 *)
(*                                                                         *)
(* A change to an open document starts (or restarts) that file's 500 ms  *)
(* timer. When it fires, the job asks whether the file exists (Fire), and *)
(* after that answer indexes the buffer (Apply). While the rename tracker *)
(* has a rename check pending on the document, or is applying a rename,   *)
(* the job is held instead, and runs once the tracker lets go.            *)
(*                                                                         *)
(* Create, Save and Rename index a file from disk, which is not one step: *)
(* the handler begins a read (the action itself) and writes the page when *)
(* the read is answered (FinishRead), and anything can happen in between. *)
(* Only the operation begun last on a path may write its page, so a read  *)
(* that a delete, a rename, a newer read or an indexed buffer overtook    *)
(* writes nothing.                                                         *)
(*                                                                         *)
(* Create, Delete and Rename are what VS Code reports: the Explorer, a    *)
(* command, a workspace edit. The extension has no file watcher, so what  *)
(* another program does to the folder reaches the index only through the  *)
(* scan, and is not modelled. The scan is modelled for what it does       *)
(* between the handlers: it lists the files (ScanList), takes the pages   *)
(* the index holds when the list arrives (ScanArrive), reads a listed     *)
(* file that is new or changed (ScanVisit), and at the end removes the    *)
(* pages whose files it did not find (ScanSweep).                          *)
(*                                                                         *)
(* A file has one text here, `buffer`: what is on disk and what is in its *)
(* editor are not told apart. Unsaved text that moves with a rename,      *)
(* which VS Code reports as a change of the new document, is the text the *)
(* rename's read gets: the smoke suite (test-vscode) checks it in VS Code.*)
(* An editor with unsaved text outlives its deleted file, so text can be  *)
(* typed into a file that is gone.                                         *)
(*                                                                         *)
(* Each handler runs to its first await on the extension host's one       *)
(* thread, so each action is one step.                                     *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Paths,             \* the file paths a run may use
    MaxVersion,        \* how many edits a run may make to one path
    MaxScans,          \* how many scans a run may make
    TimerPerFile,      \* each file has its own timer (FALSE: one timer, which a later edit takes over)
    TimerChecksFile,   \* the job skips a document whose file is gone
    CancelOnRemove,    \* deleting or renaming a file cancels its job
    RenameIndexesNew,  \* rename indexes the file at its new path
    ReadsVoided,       \* a disk read that was overtaken writes nothing
    HeldJobsRun,       \* a job the rename tracker put off runs when the tracker lets go
    SweepSkipsTouched  \* the scan removes only a page nothing has touched since the scan began

Gone == MaxVersion + 1  \* "no page" in the index
None == "none"          \* no path
Idle == [phase |-> "idle", todo |-> {}, seen |-> {}, known |-> {}, touched |-> {}]

VARIABLES
    disk,      \* the markdown files in the notes folder
    buffer,    \* the version of each path's text
    index,     \* the version of each page in the index, or Gone
    timers,    \* the paths with a pending timer
    jobs,      \* the paths whose job has seen that the file exists and will index it
    held,      \* the paths whose job the rename tracker put off
    reads,     \* the disk reads still running: <<path, the version that was read>>
    pending,   \* the path with a rename check pending, or None
    renaming,  \* a rename is being applied
    scan,      \* the scan that is running, or Idle
    scans      \* how many scans have begun

vars == <<disk, buffer, index, timers, jobs, held, reads, pending, renaming, scan, scans>>

TypeOK ==
    /\ disk \subseteq Paths
    /\ buffer \in [Paths -> 0..MaxVersion]
    /\ index \in [Paths -> 0..Gone]
    /\ timers \subseteq Paths
    /\ jobs \subseteq Paths
    /\ held \subseteq Paths
    /\ reads \subseteq Paths \X (0..MaxVersion)
    /\ pending \in Paths \cup {None}
    /\ renaming \in BOOLEAN
    /\ scan.phase \in {"idle", "list", "arrive", "visit"}
    /\ scan.todo \subseteq Paths /\ scan.seen \subseteq Paths
    /\ scan.known \subseteq Paths /\ scan.touched \subseteq Paths
    /\ scans \in 0..MaxScans

Init ==
    /\ disk = {}
    /\ buffer = [p \in Paths |-> 0]
    /\ index = [p \in Paths |-> Gone]
    /\ timers = {}
    /\ jobs = {}
    /\ held = {}
    /\ reads = {}
    /\ pending = None
    /\ renaming = FALSE
    /\ scan = Idle
    /\ scans = 0

Start(p) == IF TimerPerFile THEN timers \cup {p} ELSE {p}

\* An operation begins on the paths S: the reads of them that are running are overtaken, and
\* a scan that is running knows the paths were touched.
Void(rs, S) == IF ReadsVoided THEN {r \in rs : r[1] \notin S} ELSE rs
Touch(S) == IF scan.phase = "idle" THEN scan ELSE [scan EXCEPT !.touched = @ \cup S]

\* A new file appears (from the explorer, a command or a workspace edit): its handler begins to read it.
Create(p) ==
    /\ p \notin disk
    /\ disk' = disk \cup {p}
    /\ reads' = Void(reads, {p}) \cup {<<p, buffer[p]>>}
    /\ scan' = Touch({p})
    /\ UNCHANGED <<buffer, index, timers, jobs, held, pending, renaming, scans>>

\* A document is saved: its handler begins to read the file.
Save(p) ==
    /\ p \in disk
    /\ reads' = Void(reads, {p}) \cup {<<p, buffer[p]>>}
    /\ scan' = Touch({p})
    /\ UNCHANGED <<disk, buffer, index, timers, jobs, held, pending, renaming, scans>>

\* A read is answered, and was not overtaken: the page gets the text that was read.
FinishRead(r) ==
    /\ r \in reads
    /\ reads' = reads \ {r}
    /\ index' = [index EXCEPT ![r[1]] = r[2]]
    /\ UNCHANGED <<disk, buffer, timers, jobs, held, pending, renaming, scan, scans>>

\* A read of a file that is gone may fail instead.
FailRead(r) ==
    /\ r \in reads
    /\ r[1] \notin disk
    /\ reads' = reads \ {r}
    /\ UNCHANGED <<disk, buffer, index, timers, jobs, held, pending, renaming, scan, scans>>

\* Typing in an editor, whose file may have been deleted under it. With the cursor in a link
\* of an indexed page, the rename tracker keeps a rename check pending on the document.
Edit(p) ==
    /\ buffer[p] < MaxVersion
    /\ buffer' = [buffer EXCEPT ![p] = @ + 1]
    /\ timers' = Start(p)
    /\ held' = held \ {p}
    /\ pending' \in {pending} \cup (IF index[p] # Gone THEN {p} ELSE {})
    /\ UNCHANGED <<disk, index, jobs, reads, renaming, scan, scans>>

\* The rename tracker holds back the job of p.
Blocked(p) == renaming \/ pending = p
Hold(p) == IF HeldJobsRun THEN held \cup {p} ELSE held

\* The timer fires: the job is held, or asks whether the file exists.
Fire(p) ==
    /\ p \in timers
    /\ timers' = timers \ {p}
    /\ IF Blocked(p)
       THEN held' = Hold(p) /\ jobs' = jobs
       ELSE held' = held /\ jobs' = IF TimerChecksFile /\ p \notin disk THEN jobs ELSE jobs \cup {p}
    /\ UNCHANGED <<disk, buffer, index, reads, pending, renaming, scan, scans>>

\* The answer has come and the job was not cancelled: it is held if the tracker began to hold
\* it back meanwhile, else it indexes the buffer as it is now.
Apply(p) ==
    /\ p \in jobs
    /\ jobs' = jobs \ {p}
    /\ IF Blocked(p)
       THEN held' = Hold(p) /\ UNCHANGED <<index, reads, scan>>
       ELSE /\ held' = held
            /\ index' = [index EXCEPT ![p] = buffer[p]]
            /\ reads' = Void(reads, {p})
            /\ scan' = Touch({p})
    /\ UNCHANGED <<disk, buffer, timers, pending, renaming, scans>>

\* The rename check ends (the cursor left the link: nothing renamed, or a rename declined).
\* The jobs that were held get a timer each.
EndCheck ==
    /\ pending # None
    /\ pending' = None
    /\ timers' = timers \cup held
    /\ held' = {}
    /\ UNCHANGED <<disk, buffer, index, jobs, reads, renaming, scan, scans>>

\* A rename the person accepted is applied, which holds back every job, and ends.
BeginRenaming ==
    /\ ~renaming
    /\ renaming' = TRUE
    /\ UNCHANGED <<disk, buffer, index, timers, jobs, held, reads, pending, scan, scans>>

EndRenaming ==
    /\ renaming
    /\ renaming' = FALSE
    /\ timers' = timers \cup held
    /\ held' = {}
    /\ UNCHANGED <<disk, buffer, index, jobs, reads, pending, scan, scans>>

Drop(set, p) == IF CancelOnRemove THEN set \ {p} ELSE set

Delete(p) ==
    /\ p \in disk
    /\ disk' = disk \ {p}
    /\ index' = [index EXCEPT ![p] = Gone]
    /\ timers' = Drop(timers, p)
    /\ jobs' = Drop(jobs, p)
    /\ held' = Drop(held, p)
    /\ reads' = Void(reads, {p})
    /\ scan' = Touch({p})
    /\ UNCHANGED <<buffer, pending, renaming, scans>>

\* The old page is removed and the handler begins to read the file at its new path.
Rename(p, q) ==
    /\ p \in disk /\ q \notin disk
    /\ disk' = (disk \ {p}) \cup {q}
    /\ buffer' = [buffer EXCEPT ![q] = buffer[p]]
    /\ index' = [index EXCEPT ![p] = Gone]
    /\ timers' = Drop(timers, p)
    /\ jobs' = Drop(jobs, p)
    /\ held' = Drop(held, p)
    /\ reads' = Void(reads, {p, q}) \cup (IF RenameIndexesNew THEN {<<q, buffer[p]>>} ELSE {})
    /\ scan' = Touch({p, q})
    /\ UNCHANGED <<pending, renaming, scans>>

\* A scan begins: from here on it knows which paths are touched.
ScanBegin ==
    /\ scan.phase = "idle"
    /\ scans < MaxScans
    /\ scans' = scans + 1
    /\ scan' = [Idle EXCEPT !.phase = "list"]
    /\ UNCHANGED <<disk, buffer, index, timers, jobs, held, reads, pending, renaming>>

\* The files are listed, as the folder then is.
ScanList ==
    /\ scan.phase = "list"
    /\ scan' = [scan EXCEPT !.phase = "arrive", !.todo = disk]
    /\ UNCHANGED <<disk, buffer, index, timers, jobs, held, reads, pending, renaming, scans>>

\* The list arrives, and the scan takes the pages the index then holds.
ScanArrive ==
    /\ scan.phase = "arrive"
    /\ scan' = [scan EXCEPT !.phase = "visit", !.known = {p \in Paths : index[p] # Gone}]
    /\ UNCHANGED <<disk, buffer, index, timers, jobs, held, reads, pending, renaming, scans>>

\* The scan looks at one listed file. A file that is gone was not found. A file with no page
\* is read; a file with a page is read when its date is newer than the page's, which the one
\* text of this model cannot tell, so either may happen.
ScanVisit(p) ==
    /\ scan.phase = "visit"
    /\ p \in scan.todo
    /\ IF p \notin disk
       THEN scan' = [scan EXCEPT !.todo = @ \ {p}] /\ reads' = reads
       ELSE \/ /\ index[p] # Gone
               /\ scan' = [scan EXCEPT !.todo = @ \ {p}, !.seen = @ \cup {p}]
               /\ reads' = reads
            \/ /\ scan' = [scan EXCEPT !.todo = @ \ {p}, !.seen = @ \cup {p}, !.touched = @ \cup {p}]
               /\ reads' = Void(reads, {p}) \cup {<<p, buffer[p]>>}
    /\ UNCHANGED <<disk, buffer, index, timers, jobs, held, pending, renaming, scans>>

\* Every listed file was looked at: the pages the scan knew of whose files it did not find are removed.
ScanSweep ==
    /\ scan.phase = "visit"
    /\ scan.todo = {}
    /\ LET lost == {p \in scan.known \ scan.seen : SweepSkipsTouched => p \notin scan.touched}
       IN /\ index' = [p \in Paths |-> IF p \in lost THEN Gone ELSE index[p]]
          /\ reads' = Void(reads, lost)
    /\ scan' = Idle
    /\ UNCHANGED <<disk, buffer, timers, jobs, held, pending, renaming, scans>>

Next ==
    \/ \E p \in Paths : Create(p) \/ Save(p) \/ Edit(p) \/ Fire(p) \/ Apply(p) \/ Delete(p) \/ ScanVisit(p)
    \/ \E p, q \in Paths : Rename(p, q)
    \/ \E r \in reads : FinishRead(r) \/ FailRead(r)
    \/ EndCheck \/ BeginRenaming \/ EndRenaming
    \/ ScanBegin \/ ScanList \/ ScanArrive \/ ScanSweep

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
\* Nothing is waiting, running or held back.
Quiescent ==
    /\ timers = {} /\ jobs = {} /\ held = {} /\ reads = {}
    /\ pending = None /\ ~renaming
    /\ scan.phase = "idle"

\* Once nothing is pending, every file in the folder has a page.
EveryFileIndexed == Quiescent => \A p \in disk : index[p] # Gone

\* Once nothing is pending, every page in the index has a file: no deleted or renamed-away page
\* comes back to autocomplete, backlinks or search.
NoGhostPage == Quiescent => \A p \in Paths : index[p] # Gone => p \in disk

\* Once nothing is pending, every page holds its file's latest text, whichever files were edited together.
IndexIsFresh == Quiescent => \A p \in disk : index[p] # Gone => index[p] = buffer[p]
=============================================================================
