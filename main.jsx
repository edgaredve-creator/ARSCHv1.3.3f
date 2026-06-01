import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { PlayerArea } from './PlayerArea';
import { GameCard } from './GameCard';
import { TurnTimer } from './TurnTimer';
import { playSound } from '../../utils/sounds';
import './GameBoard.css';

// ── Action flow states ────────────────────────────────────────────────────────
// All actions require: SELECT → CONFIRM → EXECUTE (no misclicks)
const FLOW = {
  IDLE: 'idle',
  DREW_CARD: 'drew_card',
  MUST_FLIP: 'must_flip',
  GROUP_SELECT: 'group_select',
  // SPY
  SPY_SELECT: 'spy_select',       // selecting which card to spy
  // SWAP
  SWAP_MY_SELECT: 'swap_my_select',     // selecting own card
  SWAP_THEIR_SELECT: 'swap_their_select', // selecting opponent card
  SWAP_CONFIRM: 'swap_confirm',         // showing confirm button
};

export function GameBoard({ socket, gameState, roomCode, onToast }) {
  const { user } = useAuth();
  const [flow, setFlow] = useState(FLOW.IDLE);
  const [drawnCard, setDrawnCard] = useState(null);
  const [selectedMy, setSelectedMy] = useState(null);       // { idx }
  const [selectedTheir, setSelectedTheir] = useState(null); // { playerId, idx }
  const [spiedCard, setSpiedCard] = useState(null);         // card revealed by SPY
  const [groupIndices, setGroupIndices] = useState([]);
  const [actionLog, setActionLog] = useState([]);
  const [animating, setAnimating] = useState(null);         // 'draw'|'discard'|'swap'|'spy'

  const myPlayer = gameState?.players?.find(p => p.id === user?.id);
  const myIndex = gameState?.players?.findIndex(p => p.id === user?.id);
  const isMyTurn = gameState?.currentPlayerIndex === myIndex;
  const currentPlayer = gameState?.players?.[gameState?.currentPlayerIndex];
  const phase = gameState?.phase;

  // ── Socket listeners ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    socket.on('card_drawn', ({ card }) => {
      setDrawnCard(card);
      setFlow(FLOW.DREW_CARD);
      playSound('cardDraw');
      triggerAnim('draw');
    });

    socket.on('must_flip_card', () => {
      setDrawnCard(null);
      setFlow(FLOW.MUST_FLIP);
    });

    // SPY step 1 result — private card reveal, turn NOT advanced yet
    socket.on('spy_result', ({ card }) => {
      setSpiedCard({ ...card, faceUp: true });
      playSound('spy');
      resetFlow();
      // Turn advances when player closes the modal (close_spy_modal emitted then)
    });

    // SPY animation for opponents — shows which card was targeted, no content
    socket.on('spy_animation', ({ byPlayerId, byUsername, targetPlayerId, cardIndex }) => {
      setSpyAnim({ targetPlayerId, cardIndex, byUsername });
      addLog(`👁 ${byUsername} espiaron una carta`);
      setTimeout(() => setSpyAnim(null), 2500);
    });

    socket.on('spy_used', ({ byPlayerId }) => {
      addLog(`👁 Turno de spy completado`);
    });

    socket.on('action_pending', ({ action, playerId }) => {
      addLog(`🎴 ${nameOf(playerId) || currentPlayer?.username} jugó ${action}`);
    });

    socket.on('swap_done', ({ byPlayerId, targetPlayerId }) => {
      playSound('swap');
      triggerAnim('swap');
      addLog(`🔄 ${nameOf(byPlayerId)} intercambió con ${nameOf(targetPlayerId)}`);
    });

    socket.on('go_again', ({ byPlayerId }) => {
      addLog(`⚡ ${nameOf(byPlayerId)} juega de nuevo!`);
    });

    socket.on('arschmallows_called', ({ username, courtesyRound }) => {
      playSound('arschmallows');
      addLog(`🍡 ${username} cantó ARSCHMALLOWS! ${courtesyRound ? '— Ronda de cortesía' : ''}`);
    });

    socket.on('turn_timeout', () => {
      if (isMyTurn) onToast?.('⏱ Tiempo agotado!', 'error');
      resetFlow();
    });

    socket.on('turn_changed', () => resetFlow());

    socket.on('card_discarded', () => triggerAnim('discard'));

    return () => {
      ['card_drawn','must_flip_card','spy_result','spy_animation','spy_used','action_pending',
       'swap_done','go_again','arschmallows_called','turn_timeout','turn_changed','card_discarded']
        .forEach(e => socket.off(e));
    };
  }, [socket, isMyTurn, gameState]);

  useEffect(() => { if (!isMyTurn) resetFlow(); }, [isMyTurn]);

  useEffect(() => {
    if (isMyTurn && phase === 'PLAYING') {
      playSound('yourTurn');
      onToast?.('⚡ Tu turno!', 'info', 2000);
    }
  }, [gameState?.currentPlayerIndex]);

  function triggerAnim(type) {
    setAnimating(type);
    setTimeout(() => setAnimating(null), 600);
  }

  function addLog(msg) {
    setActionLog(prev => [msg, ...prev].slice(0, 6));
  }

  function nameOf(id) {
    return gameState?.players?.find(p => p.id === id)?.username || '?';
  }

  function resetFlow() {
    setFlow(FLOW.IDLE);
    setDrawnCard(null);
    setSelectedMy(null);
    setSelectedTheir(null);
    setGroupIndices([]);
  }

  // ── Actions (all require explicit confirmation) ───────────────────────────

  function drawCard(source) {
    if (!isMyTurn || flow !== FLOW.IDLE) return;
    socket?.emit('draw_card', { source });
  }

  // After drawing: swap with own facedown card
  function confirmSwapDrawn() {
    if (selectedMy === null) return;
    socket?.emit('swap_drawn_with_own', { cardIndex: selectedMy });
    playSound('cardFlip');
    resetFlow();
  }

  function discardDrawn() {
    socket?.emit('discard_drawn_card');
    setDrawnCard(null);
    setFlow(FLOW.MUST_FLIP);
  }

  // After discarding: must flip one own card
  function confirmFlip() {
    if (selectedMy === null) return;
    socket?.emit('flip_own_card', { cardIndex: selectedMy });
    playSound('cardFlip');
    resetFlow();
  }

  // Use action card
  function useActionCard() {
    if (!drawnCard || drawnCard.type !== 'ACTION') return;
    socket?.emit('play_action', { action: drawnCard.action });
    const action = drawnCard.action;
    setDrawnCard(null);
    if (action === 'SPY') setFlow(FLOW.SPY_SELECT);
    else if (action === 'SWAP') setFlow(FLOW.SWAP_MY_SELECT);
    else if (action === 'GO_AGAIN') {
      socket?.emit('resolve_go_again');
      resetFlow();
    }
  }

  // SPY: select then confirm
  function handleSpySelect(targetPlayerId, cardIdx) {
    setSelectedTheir({ playerId: targetPlayerId, idx: cardIdx });
  }

  function confirmSpy() {
    if (!selectedTheir) return;
    socket?.emit('resolve_spy', { targetPlayerId: selectedTheir.playerId, cardIndex: selectedTheir.idx });
    setSelectedTheir(null);
    // flow resets in spy_result listener
  }

  // SWAP: select own → select their → confirm
  function handleSwapMySelect(idx) {
    setSelectedMy(idx);
    setFlow(FLOW.SWAP_THEIR_SELECT);
  }

  function handleSwapTheirSelect(targetPlayerId, idx) {
    setSelectedTheir({ playerId: targetPlayerId, idx });
    setFlow(FLOW.SWAP_CONFIRM);
  }

  function confirmSwap() {
    socket?.emit('resolve_swap', {
      myCardIndex: selectedMy,
      targetPlayerId: selectedTheir.playerId,
      theirCardIndex: selectedTheir.idx,
    });
    resetFlow();
  }

  // Group discard
  function toggleGroupCard(idx) {
    setGroupIndices(prev => prev.includes(idx) ? prev.filter(i => i !== idx) : [...prev, idx]);
  }

  function confirmGroupDiscard() {
    if (groupIndices.length < 2) { onToast?.('Selecciona al menos 2 cartas', 'error'); return; }
    socket?.emit('group_discard', { cardIndices: groupIndices });
    socket?.once('group_discard_failed', ({ message }) => onToast?.(message, 'error'));
    socket?.once('group_discard_ok', () => onToast?.('¡Descarte en grupo!', 'success'));
    resetFlow();
  }

  function callArschmallows() {
    if (!isMyTurn || flow !== FLOW.IDLE || drawnCard) return;
    socket?.emit('call_arschmallows');
    playSound('arschmallows');
  }

  // ── Card click routing ────────────────────────────────────────────────────

  function handleMyCardClick(idx) {
    if (!isMyTurn) return;
    const card = myPlayer?.cards?.[idx];
    if (!card || card.faceUp) return;

    if (flow === FLOW.DREW_CARD) setSelectedMy(idx);
    else if (flow === FLOW.MUST_FLIP) setSelectedMy(idx);
    else if (flow === FLOW.GROUP_SELECT) toggleGroupCard(idx);
    else if (flow === FLOW.SWAP_MY_SELECT) handleSwapMySelect(idx);
    else if (flow === FLOW.SPY_SELECT) handleSpySelect(user.id, idx);
  }

  function handleOpponentCardClick(idx, player) {
    if (!isMyTurn) return;
    const card = player?.cards?.[idx];
    if (!card || card.faceUp) return;

    if (flow === FLOW.SPY_SELECT) handleSpySelect(player.id, idx);
    else if (flow === FLOW.SWAP_THEIR_SELECT) handleSwapTheirSelect(player.id, idx);
  }

  // ── Selectable indices ────────────────────────────────────────────────────

  function getMySelectable() {
    if (!isMyTurn || !myPlayer) return [];
    const fd = myPlayer.cards?.map((c, i) => !c.faceUp ? i : null).filter(i => i !== null) || [];
    if ([FLOW.DREW_CARD, FLOW.MUST_FLIP, FLOW.GROUP_SELECT, FLOW.SWAP_MY_SELECT, FLOW.SPY_SELECT].includes(flow)) return fd;
    return [];
  }

  function getOpponentSelectable(player) {
    if (!isMyTurn) return [];
    const fd = player.cards?.map((c, i) => !c.faceUp ? i : null).filter(i => i !== null) || [];
    if (flow === FLOW.SPY_SELECT || flow === FLOW.SWAP_THEIR_SELECT) return fd;
    return [];
  }

  // ── Hint ─────────────────────────────────────────────────────────────────

  function getHint() {
    if (!isMyTurn) return `Turno de ${currentPlayer?.username || '...'}`;
    if (flow === FLOW.IDLE) return 'Roba una carta del mazo o del descarte';
    if (flow === FLOW.DREW_CARD) {
      if (drawnCard?.type === 'ACTION') return `Carta ${drawnCard.action} — ¿Usarla o intercambiar con una tuya?`;
      return 'Elige una carta tuya para intercambiar, o descarta y voltea una';
    }
    if (flow === FLOW.MUST_FLIP) return selectedMy !== null ? '✓ Confirma voltear esta carta' : 'Toca una de tus cartas boca abajo para voltearla';
    if (flow === FLOW.GROUP_SELECT) return `${groupIndices.length} seleccionadas — 3+ iguales o 2+ acción`;
    if (flow === FLOW.SPY_SELECT) return selectedTheir ? '✓ Confirma espiar esta carta' : '👁 Toca cualquier carta boca abajo (tuya o rival)';
    if (flow === FLOW.SWAP_MY_SELECT) return '🔄 Toca UNA DE TUS cartas boca abajo';
    if (flow === FLOW.SWAP_THEIR_SELECT) return '🔄 Ahora toca la carta de un rival';
    if (flow === FLOW.SWAP_CONFIRM) return '✓ Confirma el intercambio';
    return '';
  }

  // ── Peek phase ────────────────────────────────────────────────────────────
  if (phase === 'PEEK') {
    return <PeekPhase socket={socket} gameState={gameState} myPlayer={myPlayer} />;
  }

  const opponents = gameState?.players?.filter(p => p.id !== user?.id) || [];

  return (
    <div className="game-board">
      {/* Header */}
      <div className="game-header">
        <span className="round-badge">Ronda {gameState?.round || 1} / 6</span>
        {gameState?.callerIndex != null && phase === "PLAYING" && (
          <span className="courtesy-badge">🍡 ¡Ronda de cortesía!</span>
        )}
        {phase === 'PLAYING' && (
          <TurnTimer turnStartedAt={gameState?.turnStartedAt} timeLimit={gameState?.turnTimeLimit || 45} isMyTurn={isMyTurn} />
        )}
        <div className="action-log">
          {actionLog[0] && <span className="log-entry">{actionLog[0]}</span>}
        </div>
      </div>

      {/* Opponents */}
      <div className={`opponents-grid opponents-${opponents.length}`}>
        {opponents.map(p => (
          <PlayerArea
            key={p.id}
            player={p}
            isCurrentPlayer={gameState?.players?.[gameState?.currentPlayerIndex]?.id === p.id}
            isMe={false}
            onCardClick={(idx) => handleOpponentCardClick(idx, p)}
            selectableIndices={getOpponentSelectable(p)}
            selectedIndex={flow === FLOW.SWAP_THEIR_SELECT || flow === FLOW.SPY_SELECT
              ? (selectedTheir?.playerId === p.id ? selectedTheir.idx : null)
              : null}
            spyHighlight={spyAnim?.targetPlayerId === p.id ? spyAnim.cardIndex : null}
            animating={animating}
          />
        ))}
      </div>

      {/* Table center */}
      <div className="table-center">
        <div className="pile-area" onClick={() => isMyTurn && flow === FLOW.IDLE && drawCard('draw')}>
          <div className={`pile draw-pile ${isMyTurn && flow === FLOW.IDLE ? 'clickable' : ''} ${animating === 'draw' ? 'anim-pulse' : ''}`}>
            <span className="pile-emoji">🃏</span>
            <span className="pile-count">{gameState?.drawPileCount || 0}</span>
          </div>
          <span className="pile-label">Mazo</span>
        </div>

        {/* Drawn card + its action buttons */}
        {drawnCard && (
          <div className="drawn-card-area">
            <GameCard card={drawnCard} size="lg" />
            <div className="drawn-card-actions">
              {drawnCard.type === 'ACTION' && (
                <button className="btn btn-primary btn-sm" onClick={useActionCard}>
                  ⚡ Usar {drawnCard.action}
                </button>
              )}
              <button className="btn btn-ghost btn-sm" onClick={discardDrawn}>
                Descartar y voltear
              </button>
            </div>
          </div>
        )}

        <div className="pile-area" onClick={() => isMyTurn && flow === FLOW.IDLE && gameState?.topDiscard && drawCard('discard')}>
          <div className={`pile discard-pile ${isMyTurn && flow === FLOW.IDLE && gameState?.topDiscard ? 'clickable' : ''} ${animating === 'discard' ? 'anim-pulse' : ''}`}>
            {gameState?.topDiscard
              ? <GameCard card={gameState.topDiscard} size="md" />
              : <span className="pile-emoji">⬜</span>}
          </div>
          <span className="pile-label">Descarte</span>
        </div>
      </div>

      {/* Hint */}
      <div className={`hint-bar ${isMyTurn ? 'my-turn' : ''}`}>{getHint()}</div>

      {/* My area */}
      <div className="my-area">
        <PlayerArea
          player={myPlayer || { username: user?.username, cards: [], totalScore: 0, avatar: user?.avatar }}
          isCurrentPlayer={isMyTurn}
          isMe
          onCardClick={handleMyCardClick}
          selectableIndices={getMySelectable()}
          selectedIndex={selectedMy}
          groupIndices={groupIndices}
          animating={animating}
        />

        {/* Context-sensitive action buttons */}
        <div className="my-actions">
          {isMyTurn && flow === FLOW.IDLE && (
            <>
              <button className="btn btn-primary arschmallows-btn" onClick={callArschmallows}>
                🍡 Arschmallows!
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => { setFlow(FLOW.GROUP_SELECT); setGroupIndices([]); }}>
                🃏 Descarte grupo
              </button>
            </>
          )}

          {/* DREW_CARD: selected a card to swap with */}
          {flow === FLOW.DREW_CARD && selectedMy !== null && (
            <div className="confirm-bar">
              <button className="btn btn-primary btn-sm" onClick={confirmSwapDrawn}>✓ Intercambiar</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setSelectedMy(null)}>✗ Cancelar</button>
            </div>
          )}

          {/* MUST_FLIP: selected a card to flip */}
          {flow === FLOW.MUST_FLIP && selectedMy !== null && (
            <div className="confirm-bar">
              <button className="btn btn-primary btn-sm" onClick={confirmFlip}>✓ Voltear carta</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setSelectedMy(null)}>✗ Cancelar</button>
            </div>
          )}

          {/* GROUP SELECT */}
          {flow === FLOW.GROUP_SELECT && (
            <div className="confirm-bar">
              <span className="confirm-count">{groupIndices.length} selec.</span>
              <button className="btn btn-primary btn-sm" onClick={confirmGroupDiscard} disabled={groupIndices.length < 2}>
                ✓ Descartar grupo
              </button>
              <button className="btn btn-ghost btn-sm" onClick={resetFlow}>✗ Cancelar</button>
            </div>
          )}

          {/* SPY: target selected */}
          {flow === FLOW.SPY_SELECT && selectedTheir && (
            <div className="confirm-bar">
              <button className="btn btn-primary btn-sm" onClick={confirmSpy}>👁 Espiar carta</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setSelectedTheir(null)}>✗ Cambiar selección</button>
            </div>
          )}
          {flow === FLOW.SPY_SELECT && !selectedTheir && (
            <div className="confirm-bar">
              <button className="btn btn-ghost btn-sm" onClick={resetFlow}>✗ Cancelar</button>
            </div>
          )}

          {/* SWAP: confirm */}
          {flow === FLOW.SWAP_CONFIRM && (
            <div className="confirm-bar">
              <button className="btn btn-primary btn-sm" onClick={confirmSwap}>🔄 Confirmar intercambio</button>
              <button className="btn btn-ghost btn-sm" onClick={() => { setSelectedTheir(null); setFlow(FLOW.SWAP_THEIR_SELECT); }}>✗ Cambiar selección</button>
            </div>
          )}
          {(flow === FLOW.SWAP_MY_SELECT || flow === FLOW.SWAP_THEIR_SELECT) && (
            <div className="confirm-bar">
              <button className="btn btn-ghost btn-sm" onClick={resetFlow}>✗ Cancelar SWAP</button>
            </div>
          )}
        </div>
      </div>

      {/* SPY result modal — private, only this player */}
      {spiedCard && (
        <div className="spy-popup">
          <div className="spy-popup-inner">
            <p className="spy-popup-title">👁 Solo tú puedes ver esto</p>
            <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '-8px' }}>Los demás esperan a que cierres</p>
            <GameCard card={spiedCard} size="lg" />
            <button className="btn btn-primary btn-sm" onClick={() => {
              setSpiedCard(null);
              socket?.emit('close_spy_modal');
            }}>✓ Listo, cerrar</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Peek Phase ────────────────────────────────────────────────────────────────
function PeekPhase({ socket, gameState, myPlayer }) {
  const [peekedCards, setPeekedCards] = useState({});
  const [confirmed, setConfirmed] = useState(false);

  function peekCard(idx) {
    if (Object.keys(peekedCards).length >= 2 || peekedCards[idx]) return;
    socket?.emit('peek_card', { cardIndex: idx });
    socket?.once('card_peeked', ({ card, index }) => {
      setPeekedCards(prev => ({ ...prev, [index]: card }));
    });
  }

  function confirm() {
    socket?.emit('confirm_peek');
    setConfirmed(true);
  }

  const waitingCount = gameState?.players?.filter(p => !p.peekConfirmed).length || 0;

  return (
    <div className="peek-phase">
      <div className="peek-title">
        <h2>👀 Mira 2 de tus cartas</h2>
        <p>Tócalas para verlas. ¡Recuérdalas bien, desaparecerán!</p>
      </div>
      <div className="peek-cards">
        {myPlayer?.cards?.map((card, i) => (
          <div
            key={i}
            className={`peek-card-wrap ${peekedCards[i] ? 'peeked' : ''} ${Object.keys(peekedCards).length >= 2 && !peekedCards[i] ? 'disabled' : ''}`}
            onClick={() => !confirmed && peekCard(i)}
          >
            <GameCard card={peekedCards[i] ? { ...peekedCards[i], faceUp: true } : card} size="lg" peeked={!!peekedCards[i]} />
          </div>
        ))}
      </div>
      {!confirmed ? (
        <button className="btn btn-primary btn-lg" onClick={confirm} disabled={Object.keys(peekedCards).length < 2}>
          ✓ ¡Las recuerdo!
        </button>
      ) : (
        <div className="waiting-text">⏳ Esperando a {waitingCount} jugador{waitingCount !== 1 ? 'es' : ''}...</div>
      )}
    </div>
  );
}
