----------------------------- MODULE KanbanCard -----------------------------
(***************************************************************************)
(* One kanban card, its file, and the programs that write the file.       *)
(* Code: vs-code-extension/src/KanbanStore.ts (save, writeCard,           *)
(* currentFile, takeOutsideChanges, loadCards) and KanbanQueue.ts.        *)
(*                                                                         *)
(* The store holds the card in memory (mem) and what its file held when   *)
(* it was last read or written (base). The board changes the card in      *)
(* memory at once (BoardEdit, BoardMove) and asks for a write. Writes and *)
(* reloads run one at a time, in the order asked for (queue). A write     *)
(* reads the file as it is now (WriteRead), takes into memory what        *)
(* changed in it since base, and writes (WritePut).                       *)
(*                                                                         *)
(* Another program (a person in an editor, a sync client, git) edits the  *)
(* file, moves it to another lane's folder or deletes it (Outside...).    *)
(* The card has two fields: one only the board changes (board) and one    *)
(* only the other program changes (outside), so a value lost by either    *)
(* side shows.                                                            *)
(*                                                                         *)
(* The gap. The store's read and its write are two steps, and no lock is  *)
(* shared with other programs: what another program does between the two  *)
(* is written over. The built configuration checks them as one step       *)
(* (AtomicWrite). bugs/OutsideWriteInTheGap.cfg checks them as two and    *)
(* shows the loss. It is expected to keep failing.                        *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    Lanes,              \* the lane folders of the board
    MaxBoard,           \* how many changes the board may make
    MaxOutside,         \* how many changes another program may make
    MaxReloads,         \* how many reloads may be asked for (a file watcher, the panel opening)
    CompareBeforeWrite, \* a write takes into memory what changed in the file since it was last read
    ReloadMerges,       \* a reload gives a card with a write to come what changed in its file
    LookForMovedFile,   \* a write looks in the other lanes for a file that is not where it was
    GoneIsGone,         \* a card whose file is in no lane is not written again
    AtomicWrite         \* nothing else happens between a write's read and its write

VARIABLES
    files,     \* each lane's folder: the card's file there, if any
    mem,       \* the card in the store's memory
    base,      \* the card's file as the store last read or wrote it
    queue,     \* the operations asked for and not done, oldest first: "write" or "reload"
    pc,        \* "idle", or "writing" between a write's read and its write
    seen,      \* the file as the write in progress read it
    boardOps,  \* how many changes the board made: the board field's newest value
    edits,     \* how many times another program edited the file: the outside field's newest value
    outsideOps,\* how many changes another program made
    reloads,   \* how many reloads were asked for
    deleted    \* another program deleted the card's file

vars == <<files, mem, base, queue, pc, seen, boardOps, edits, outsideOps, reloads, deleted>>

Absent == [there |-> FALSE, board |-> 0, outside |-> 0]
NoCard == [there |-> FALSE, lane |-> "none", board |-> 0, outside |-> 0]
Card(l, f) == [there |-> TRUE, lane |-> l, board |-> f.board, outside |-> f.outside]
FileOf(c) == [there |-> TRUE, board |-> c.board, outside |-> c.outside]
Holding == {l \in Lanes : files[l].there}
First == CHOOSE l \in Lanes : TRUE

Init ==
    /\ files = [l \in Lanes |-> IF l = First THEN [there |-> TRUE, board |-> 0, outside |-> 0] ELSE Absent]
    /\ mem = Card(First, files[First]) /\ base = mem
    /\ queue = <<>> /\ pc = "idle" /\ seen = NoCard
    /\ boardOps = 0 /\ edits = 0 /\ outsideOps = 0 /\ reloads = 0 /\ deleted = FALSE

\* What changed in the file since `b` was read goes into the card in memory. A field changed on
\* the board since then keeps the board's value.
Merge(m, b, d) ==
    [there |-> TRUE,
     lane |-> IF m.lane = b.lane THEN d.lane ELSE m.lane,
     board |-> IF m.board = b.board THEN d.board ELSE m.board,
     outside |-> IF m.outside = b.outside THEN d.outside ELSE m.outside]

\* ---- The board ----------------------------------------------------------
BoardEdit ==
    /\ mem.there /\ boardOps < MaxBoard
    /\ boardOps' = boardOps + 1
    /\ mem' = [mem EXCEPT !.board = boardOps + 1]
    /\ queue' = Append(queue, "write")
    /\ UNCHANGED <<files, base, pc, seen, edits, outsideOps, reloads, deleted>>

BoardMove ==
    /\ mem.there /\ boardOps < MaxBoard
    /\ \E l \in Lanes \ {mem.lane} :
        /\ mem' = [mem EXCEPT !.lane = l, !.board = boardOps + 1]
    /\ boardOps' = boardOps + 1
    /\ queue' = Append(queue, "write")
    /\ UNCHANGED <<files, base, pc, seen, edits, outsideOps, reloads, deleted>>

AskReload ==
    /\ reloads < MaxReloads
    /\ reloads' = reloads + 1
    /\ queue' = Append(queue, "reload")
    /\ UNCHANGED <<files, mem, base, pc, seen, boardOps, edits, outsideOps, deleted>>

\* ---- The store, one operation at a time ---------------------------------
WriteToCome(q) == \E i \in 1..Len(q) : q[i] = "write"

Reload ==
    /\ pc = "idle" /\ queue # <<>> /\ Head(queue) = "reload"
    /\ queue' = Tail(queue)
    /\ IF Holding = {}
       THEN \* No file in a lane. A card with a write to come stays: that write looks for its file.
            IF WriteToCome(Tail(queue)) /\ mem.there THEN UNCHANGED <<mem, base>> ELSE mem' = NoCard /\ base' = NoCard
       ELSE \E l \in Holding :
            LET disk == Card(l, files[l]) IN
            /\ base' = disk
            /\ mem' = IF WriteToCome(Tail(queue)) /\ mem.there /\ base.there
                      THEN (IF ReloadMerges THEN Merge(mem, base, disk) ELSE mem)
                      ELSE disk
    /\ UNCHANGED <<files, pc, seen, boardOps, edits, outsideOps, reloads, deleted>>

\* A write reads the card's file where it was, or where another program moved it.
WriteRead ==
    /\ pc = "idle" /\ queue # <<>> /\ Head(queue) = "write"
    /\ IF ~mem.there \/ ~base.there
       THEN \* The card was found gone by an earlier write: the person was told
            /\ queue' = Tail(queue) /\ UNCHANGED <<mem, base, pc, seen>>
       ELSE LET at == IF files[base.lane].there THEN {base.lane} ELSE IF LookForMovedFile THEN Holding ELSE {} IN
            IF at = {}
            THEN IF GoneIsGone
                 THEN /\ mem' = NoCard /\ base' = NoCard /\ queue' = Tail(queue) /\ UNCHANGED <<pc, seen>>
                 ELSE /\ seen' = NoCard /\ pc' = "writing" /\ UNCHANGED <<mem, base, queue>>
            ELSE \E l \in at :
                 LET disk == Card(l, files[l]) IN
                 /\ seen' = disk
                 /\ mem' = IF CompareBeforeWrite /\ disk # base THEN Merge(mem, base, disk) ELSE mem
                 /\ pc' = "writing"
                 /\ UNCHANGED <<base, queue>>
    /\ UNCHANGED <<files, boardOps, edits, outsideOps, reloads, deleted>>

\* The card as it is in memory now is written to its lane, and the file it was read from is removed.
WritePut ==
    /\ pc = "writing"
    /\ files' = [l \in Lanes |->
                    IF l = mem.lane THEN FileOf(mem)
                    ELSE IF seen.there /\ l = seen.lane THEN Absent
                    ELSE files[l]]
    /\ base' = mem
    /\ pc' = "idle" /\ seen' = NoCard
    /\ queue' = Tail(queue)
    /\ UNCHANGED <<mem, boardOps, edits, outsideOps, reloads, deleted>>

\* ---- Another program -----------------------------------------------------
OutsideEdit ==
    /\ outsideOps < MaxOutside
    /\ \E l \in Holding : files' = [files EXCEPT ![l].outside = edits + 1]
    /\ edits' = edits + 1 /\ outsideOps' = outsideOps + 1
    /\ UNCHANGED <<mem, base, queue, pc, seen, boardOps, reloads, deleted>>

OutsideMove ==
    /\ outsideOps < MaxOutside
    /\ \E from \in Holding, to \in Lanes \ Holding :
        files' = [files EXCEPT ![to] = files[from], ![from] = Absent]
    /\ outsideOps' = outsideOps + 1
    /\ UNCHANGED <<mem, base, queue, pc, seen, boardOps, edits, reloads, deleted>>

OutsideDelete ==
    /\ outsideOps < MaxOutside
    /\ Holding # {}
    /\ files' = [l \in Lanes |-> Absent]
    /\ deleted' = TRUE /\ outsideOps' = outsideOps + 1
    /\ UNCHANGED <<mem, base, queue, pc, seen, boardOps, edits, reloads>>

Next ==
    IF AtomicWrite /\ pc = "writing"
    THEN WritePut
    ELSE \/ BoardEdit \/ BoardMove \/ AskReload
         \/ Reload \/ WriteRead \/ WritePut
         \/ OutsideEdit \/ OutsideMove \/ OutsideDelete

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK ==
    /\ \A l \in Lanes : files[l].there \in BOOLEAN /\ files[l].board \in 0..MaxBoard /\ files[l].outside \in 0..MaxOutside
    /\ mem.there \in BOOLEAN /\ base.there \in BOOLEAN
    /\ pc \in {"idle", "writing"}
    /\ boardOps \in 0..MaxBoard /\ edits \in 0..MaxOutside /\ outsideOps \in 0..MaxOutside

\* R-KANBAN-1: one file for each card, whatever moved it.
OneFilePerId == Cardinality(Holding) <= 1

\* R-KANBAN-2: what another program wrote into the file is never replaced by what the store read earlier.
OutsideEditKept == \A l \in Holding : files[l].outside = edits

\* R-KANBAN-2: a card another program deleted is not brought back.
OutsideDeleteKept == deleted => Holding = {}

\* R-KANBAN-3: with nothing left to do, what the person changed on the board is in the file.
BoardEditKept == (queue = <<>> /\ pc = "idle" /\ ~deleted) => \E l \in Holding : files[l].board = boardOps
=============================================================================
