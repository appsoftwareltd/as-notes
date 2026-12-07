------------------------------ MODULE SafeSave ------------------------------
(***************************************************************************)
(* Saving the password safe while a person goes on working.               *)
(* Code: vs-code-extension/src/SafeSessionService.ts (save, write,        *)
(* replaceFile, lock) and SafeEditorPanel.ts (commit, commitDirtyDrafts). *)
(*                                                                         *)
(* One editor holds a draft. Type changes it. Save copies the draft into  *)
(* the open safe (Commit), reads the safe's contents to encrypt them       *)
(* (Encrypt), compares the file with what was last read or written here   *)
(* (Compare) and puts the new bytes in its place (Replace). More saves    *)
(* may be asked for while one runs: from another editor, or a lock. A     *)
(* write may fail (WriteFails), and another program may write the file    *)
(* (Outside): KeePassXC, a sync client. Versions count changes.           *)
(*                                                                         *)
(* A lock commits the draft (LockCommit), saves (LockSave), and wipes the *)
(* safe and closes the editor (LockWipe) when nothing is unsaved, no save *)
(* waits or runs, and the editor holds nothing uncommitted. Else it goes  *)
(* round again (LockAgain).                                               *)
(*                                                                         *)
(* When the file is not as it was last read or written here, a person who *)
(* is there (Attended) chooses: write over it, save a copy, or cancel.    *)
(* With no one there, a copy is written.                                  *)
(*                                                                         *)
(* The gap. The comparison and the rename are two steps in the code, and  *)
(* no lock is shared with other programs: a write by another program      *)
(* between the two is replaced. The built configuration checks them as    *)
(* one step (AtomicReplace). bugs/OutsideWriteInTheGap.cfg checks them as *)
(* two and shows the loss. It is expected to keep failing.                *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    MaxVersion,            \* how many changes a run may make
    MaxSaves,              \* how many saves a run may ask for
    MaxFailures,           \* how many writes may fail
    MaxOutside,            \* how many times another program may write the file
    OneSaveAtATime,        \* a save starts when the one before it has ended
    CleanBeforeRead,       \* the safe is marked clean before its contents are read, not after the write
    KeepTypedText,         \* the end of a save keeps a draft that changed while it ran
    RestoreDirtyOnFailure, \* a save that fails marks the safe as changed again
    CompareBeforeWrite,    \* the file is compared with what was last read or written here before it is replaced
    AtomicReplace,         \* nothing else happens between the comparison and the rename
    LockWaitsForSaves,     \* a lock wipes the safe only when no save waits or runs
    LockRechecksDrafts,    \* a lock looks at the editor again after its save
    Attended               \* a person is there to choose when the file changed

VARIABLES
    changes,  \* how many changes were made: the version given to each is the number of changes by then
    draft,    \* the editor's version
    shown,    \* the newest version the person typed into the editor
    safe,     \* the open safe's version
    dirty,    \* the safe is marked as changed since the last save
    file,     \* what the file holds: <<"here", version>> or <<"other", n>>, the nth write of another program
    known,    \* the file as it was last read or written here
    written,  \* the version this session wrote last, to the file or to a copy
    waiting,  \* saves asked for and not started, oldest first: the draft each committed, and whether a lock asked
    writing,  \* the saves being encrypted and written
    asked,    \* how many saves have been asked for
    failures, \* how many writes have failed
    outside,  \* how many times another program has written the file
    lock,     \* "open", then "commit" and "save" while a lock runs, then "locked"
    lost      \* a write of another program was replaced without the person choosing to

vars == <<changes, draft, shown, safe, dirty, file, known, written, waiting, writing, asked, failures, outside, lock, lost>>

Here(v) == <<"here", v>>
Other(n) == <<"other", n>>
Open == lock # "locked"
NoSaves == waiting = <<>> /\ writing = {}

Init ==
    /\ changes = 0 /\ draft = 0 /\ shown = 0 /\ safe = 0 /\ dirty = FALSE
    /\ file = Here(0) /\ known = Here(0) /\ written = 0
    /\ waiting = <<>> /\ writing = {} /\ asked = 0 /\ failures = 0 /\ outside = 0
    /\ lock = "open" /\ lost = FALSE

\* Typing in the editor: the draft has text the safe does not. The editor is there until the lock closes it.
Type ==
    /\ Open /\ changes < MaxVersion
    /\ changes' = changes + 1
    /\ draft' = changes + 1
    /\ shown' = changes + 1
    /\ UNCHANGED <<safe, dirty, file, known, written, waiting, writing, asked, failures, outside, lock, lost>>

\* Save in the editor: the draft goes into the safe, and a save of the safe is asked for.
Commit ==
    /\ Open /\ asked < MaxSaves
    /\ safe' = IF draft > safe THEN draft ELSE safe
    /\ dirty' = (dirty \/ draft > safe)
    /\ waiting' = Append(waiting, [draft |-> draft, byLock |-> FALSE])
    /\ asked' = asked + 1
    /\ UNCHANGED <<changes, draft, shown, file, known, written, writing, failures, outside, lock, lost>>

\* A save starts: the contents are read. A safe that is clean by then is not written.
Encrypt ==
    /\ waiting # <<>>
    /\ OneSaveAtATime => writing = {}
    /\ waiting' = Tail(waiting)
    /\ IF dirty /\ Open
       THEN /\ writing' = writing \cup {[id |-> asked - Len(waiting), version |-> safe, draft |-> Head(waiting).draft,
                                         byLock |-> Head(waiting).byLock, stage |-> "encrypted", saw |-> known]}
            /\ dirty' = IF CleanBeforeRead THEN FALSE ELSE dirty
       ELSE UNCHANGED <<writing, dirty>>
    /\ UNCHANGED <<changes, draft, shown, safe, file, known, written, asked, failures, outside, lock, lost>>

\* The editor after its save ended well: it takes the safe's text, unless it was typed into meanwhile.
DraftAfter(w) == IF w.byLock \/ ~Open THEN draft ELSE IF KeepTypedText /\ draft # w.draft THEN draft ELSE safe

\* The bytes are ready. The file is as it was last read or written here: it will be replaced.
CompareSame(w) ==
    /\ w \in writing /\ w.stage = "encrypted"
    /\ ~CompareBeforeWrite \/ file = known
    /\ writing' = (writing \ {w}) \cup {[w EXCEPT !.stage = "replace", !.saw = IF CompareBeforeWrite THEN file ELSE known]}
    /\ UNCHANGED <<changes, draft, shown, safe, dirty, file, known, written, waiting, asked, failures, outside, lock, lost>>

\* The file changed, and the person chooses to write over it.
ChooseOverwrite(w) ==
    /\ w \in writing /\ w.stage = "encrypted"
    /\ CompareBeforeWrite /\ file # known /\ Attended
    /\ writing' = (writing \ {w}) \cup {[w EXCEPT !.stage = "replace", !.saw = file]}
    /\ UNCHANGED <<changes, draft, shown, safe, dirty, file, known, written, waiting, asked, failures, outside, lock, lost>>

\* The file changed, and this session's version is saved as a copy: the person's choice, or no one is there.
SaveCopy(w) ==
    /\ w \in writing /\ w.stage = "encrypted"
    /\ CompareBeforeWrite /\ file # known
    /\ writing' = writing \ {w}
    /\ written' = w.version
    /\ dirty' = IF CleanBeforeRead THEN dirty ELSE FALSE
    /\ draft' = DraftAfter(w)
    /\ UNCHANGED <<changes, shown, safe, file, known, waiting, asked, failures, outside, lock, lost>>

\* The file changed, and the person cancels: nothing is written, and a lock that asked gives up.
ChooseCancel(w) ==
    /\ w \in writing /\ w.stage = "encrypted"
    /\ CompareBeforeWrite /\ file # known /\ Attended
    /\ writing' = writing \ {w}
    /\ dirty' = IF Open THEN TRUE ELSE dirty
    /\ lock' = IF w.byLock /\ Open THEN "open" ELSE lock
    /\ UNCHANGED <<changes, draft, shown, safe, file, known, written, waiting, asked, failures, outside, lost>>

\* The new bytes take the file's place. The editor is told its save is done.
Replace(w) ==
    /\ w \in writing /\ w.stage = "replace"
    /\ lost' = (lost \/ file # w.saw)
    /\ file' = Here(w.version)
    /\ known' = Here(w.version)
    /\ written' = w.version
    /\ writing' = writing \ {w}
    /\ dirty' = IF CleanBeforeRead THEN dirty ELSE FALSE
    /\ draft' = DraftAfter(w)
    /\ UNCHANGED <<changes, shown, safe, waiting, asked, failures, outside, lock>>

\* A write fails: a full disk, a file that cannot be renamed. A lock a person asked for gives up,
\* an unattended one locks all the same.
WriteFails(w) ==
    /\ w \in writing /\ failures < MaxFailures
    /\ failures' = failures + 1
    /\ writing' = writing \ {w}
    /\ dirty' = IF RestoreDirtyOnFailure /\ Open THEN TRUE ELSE dirty
    /\ lock' = IF w.byLock /\ Open THEN (IF Attended THEN "open" ELSE "locked") ELSE lock
    /\ UNCHANGED <<changes, draft, shown, safe, file, known, written, waiting, asked, outside, lost>>

\* Another program writes the file.
Outside ==
    /\ outside < MaxOutside
    /\ outside' = outside + 1
    /\ file' = Other(outside + 1)
    /\ UNCHANGED <<changes, draft, shown, safe, dirty, known, written, waiting, writing, asked, failures, lock, lost>>

\* A lock is asked for.
LockAsk ==
    /\ lock = "open"
    /\ lock' = "commit"
    /\ UNCHANGED <<changes, draft, shown, safe, dirty, file, known, written, waiting, writing, asked, failures, outside, lost>>

\* The lock commits the editor's draft.
LockCommit ==
    /\ lock = "commit"
    /\ safe' = IF draft > safe THEN draft ELSE safe
    /\ dirty' = (dirty \/ draft > safe)
    /\ lock' = "save"
    /\ UNCHANGED <<changes, draft, shown, file, known, written, waiting, writing, asked, failures, outside, lost>>

LockIsSaving == (\E i \in 1..Len(waiting) : waiting[i].byLock) \/ (\E w \in writing : w.byLock)

\* The lock asks for a save of what is unsaved, and waits for it.
LockSave ==
    /\ lock = "save" /\ dirty /\ ~LockIsSaving /\ asked < MaxSaves
    /\ waiting' = Append(waiting, [draft |-> draft, byLock |-> TRUE])
    /\ asked' = asked + 1
    /\ UNCHANGED <<changes, draft, shown, safe, dirty, file, known, written, writing, failures, outside, lock, lost>>

\* Text was typed while the lock saved: it commits and saves again.
LockAgain ==
    /\ lock = "save" /\ ~dirty /\ NoSaves /\ LockRechecksDrafts /\ draft > safe
    /\ lock' = "commit"
    /\ UNCHANGED <<changes, draft, shown, safe, dirty, file, known, written, waiting, writing, asked, failures, outside, lost>>

\* The safe is wiped and the editor closes.
LockWipe ==
    /\ lock = "save" /\ ~dirty /\ ~LockIsSaving
    /\ LockWaitsForSaves => NoSaves
    /\ LockRechecksDrafts => draft <= safe
    /\ lock' = "locked"
    /\ UNCHANGED <<changes, draft, shown, safe, dirty, file, known, written, waiting, writing, asked, failures, outside, lost>>

Replacing == {w \in writing : w.stage = "replace"}

Next ==
    IF AtomicReplace /\ Replacing # {}
    THEN \E w \in Replacing : Replace(w)
    ELSE \/ Type \/ Commit \/ Encrypt \/ Outside
         \/ LockAsk \/ LockCommit \/ LockSave \/ LockAgain \/ LockWipe
         \/ \E w \in writing : CompareSame(w) \/ ChooseOverwrite(w) \/ SaveCopy(w) \/ ChooseCancel(w) \/ Replace(w) \/ WriteFails(w)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK ==
    /\ changes \in 0..MaxVersion /\ draft \in 0..MaxVersion /\ safe \in 0..MaxVersion
    /\ written \in 0..MaxVersion /\ dirty \in BOOLEAN /\ lost \in BOOLEAN
    /\ Len(waiting) \in 0..MaxSaves /\ failures \in 0..MaxFailures /\ outside \in 0..MaxOutside
    /\ lock \in {"open", "commit", "save", "locked"}
    /\ file \in ({"here"} \X (0..MaxVersion)) \cup ({"other"} \X (1..MaxOutside))

\* R-SAFE-1: text a person typed is never replaced in the editor by older text.
TypedTextKept == Open => draft = shown

\* R-SAFE-2: with nothing being saved and the safe not marked as changed, what was written last is current.
FileIsCurrent == (Open /\ NoSaves /\ ~dirty) => written = safe

\* R-SAFE-4: a lock loses nothing: everything typed before the editor closed was written.
LockLosesNothing == lock = "locked" => written = shown

\* What another program wrote is replaced only when the person chose that.
OutsideEditKept == ~lost
=============================================================================
