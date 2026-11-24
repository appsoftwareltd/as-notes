------------------------------ MODULE SafeSave ------------------------------
(***************************************************************************)
(* Saving the password safe while a person goes on working.               *)
(* Code: vs-code-extension/src/SafeSessionService.ts (save, write, lock)  *)
(* and SafeEditorPanel.ts (commit).                                        *)
(*                                                                         *)
(* One editor holds a draft. Type changes it. Save copies the draft into  *)
(* the open safe (Commit), reads the safe's contents to encrypt them       *)
(* (Encrypt) and, when the bytes are ready, writes the file (Write). More  *)
(* saves may be asked for while one runs: from another editor, or a lock.  *)
(* Versions count changes.                                                  *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    MaxVersion,        \* how many changes a run may make
    MaxSaves,          \* how many saves a run may ask for
    OneSaveAtATime,    \* a save starts when the one before it has ended
    CleanBeforeRead,   \* the safe is marked clean before its contents are read, not after the write
    KeepTypedText      \* the end of a save keeps a draft that changed while it ran

VARIABLES
    changes,  \* how many changes were made: the version given to each is the number of changes by then
    draft,    \* the editor's version
    shown,    \* the newest version the person typed into the editor
    safe,     \* the open safe's version
    dirty,    \* the safe is marked as changed since the last save
    file,     \* the file's version
    waiting,  \* saves asked for and not started: the version of the draft each committed, oldest first
    writing,  \* the saves being encrypted and written: <<id, version of the safe, version of the draft committed>>
    asked     \* how many saves have been asked for

vars == <<changes, draft, shown, safe, dirty, file, waiting, writing, asked>>

Init ==
    /\ changes = 0 /\ draft = 0 /\ shown = 0 /\ safe = 0 /\ dirty = FALSE /\ file = 0
    /\ waiting = <<>> /\ writing = {} /\ asked = 0

\* Typing in the editor: the draft has text the safe does not.
Type ==
    /\ changes < MaxVersion
    /\ changes' = changes + 1
    /\ draft' = changes + 1
    /\ shown' = changes + 1
    /\ UNCHANGED <<safe, dirty, file, waiting, writing, asked>>

\* Save in the editor: the draft goes into the safe, and a save of the safe is asked for.
Commit ==
    /\ asked < MaxSaves
    /\ safe' = IF draft > safe THEN draft ELSE safe
    /\ dirty' = (dirty \/ draft > safe)
    /\ waiting' = Append(waiting, draft)
    /\ asked' = asked + 1
    /\ UNCHANGED <<changes, draft, shown, file, writing>>

\* A save starts: the contents are read. A safe that is clean by then is not written.
Encrypt ==
    /\ waiting # <<>>
    /\ OneSaveAtATime => writing = {}
    /\ waiting' = Tail(waiting)
    /\ IF dirty
       THEN /\ writing' = writing \cup {<<asked - Len(waiting), safe, Head(waiting)>>}
            /\ dirty' = IF CleanBeforeRead THEN FALSE ELSE dirty
       ELSE UNCHANGED <<writing, dirty>>
    /\ UNCHANGED <<changes, draft, shown, safe, file, asked>>

\* The bytes are written. The editor is told its save is done and takes the safe's text.
Write(w) ==
    /\ w \in writing
    /\ file' = w[2]
    /\ writing' = writing \ {w}
    /\ dirty' = IF CleanBeforeRead THEN dirty ELSE FALSE
    /\ draft' = IF KeepTypedText /\ draft # w[3] THEN draft ELSE safe
    /\ UNCHANGED <<changes, shown, safe, waiting, asked>>

Next == Type \/ Commit \/ Encrypt \/ \E w \in writing : Write(w)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK ==
    /\ changes \in 0..MaxVersion /\ draft \in 0..MaxVersion /\ safe \in 0..MaxVersion
    /\ file \in 0..MaxVersion /\ dirty \in BOOLEAN /\ Len(waiting) \in 0..MaxSaves

\* R-SAFE-1: text a person typed is never replaced in the editor by older text.
TypedTextKept == draft = shown

\* R-SAFE-2: with nothing being saved and the safe not marked as changed, the file is current.
FileIsCurrent == (waiting = <<>> /\ writing = {} /\ ~dirty) => file = safe
=============================================================================
