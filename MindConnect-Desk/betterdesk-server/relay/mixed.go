package relay

import (
	"bytes"
	"context"
	"io"
	"log"
	"net"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/unitronix/betterdesk-server/codec"
	"github.com/unitronix/betterdesk-server/config"
)

// startMixedRelay bridges a native TCP relay peer (BytesCodec frames) with a
// WebSocket Mode peer (one raw payload per binary message). Used when panel
// Web Remote proxies to :21117 while the target connects on :21119 (#397).
// Naive byte copy between transports corrupts the E2E handshake (#290).
func (s *Server) startMixedRelay(tcpConn net.Conn, ws *websocket.Conn, tcpAddr, wsAddr, uuid string) {
	if s.sessionLimiter != nil {
		ips := make([]string, 0, 2)
		for _, addr := range []string{tcpAddr, wsAddr} {
			ip, _, err := net.SplitHostPort(addr)
			if err != nil {
				ip = addr
			}
			if !s.sessionLimiter.Acquire(ip) {
				log.Printf("[relay] Active session limit exceeded for %s (UUID %s)", ip, relayUUIDLogID(uuid))
				tcpConn.Close()
				_ = ws.Close(websocket.StatusNormalClosure, "")
				return
			}
			ips = append(ips, ip)
		}
		defer func() {
			for _, ip := range ips {
				s.sessionLimiter.Release(ip)
			}
		}()
	}

	s.ActiveSessions.Add(1)
	s.TotalRelayed.Add(1)

	log.Printf("[relay] Pair established: %s <-> %s (UUID: %s, transport=mixed)",
		tcpAddr, wsAddr, relayUUIDLogID(uuid))

	if s.onRelayStart != nil {
		s.onRelayStart(uuid)
	}

	var paceTCP, paceWS io.Writer
	if s.bwLimiter != nil {
		_ = s.bwLimiter.WrapReader(bytes.NewReader(nil))
		_ = s.bwLimiter.WrapReader(bytes.NewReader(nil))
		paceTCP = s.bwLimiter.WrapWriter(io.Discard)
		paceWS = s.bwLimiter.WrapWriter(io.Discard)
	}

	idle := relaySessionIdleTimeout
	ws.SetReadLimit(MaxWSRelayMessage)

	// MindCore-Desk fix: idle is tracked for the whole session (either
	// direction), like the native TCP pipe's idleTimeoutConn. Previously each
	// direction had its own 30s read deadline, so a viewer that sent nothing
	// for 30s (sitting at the password prompt, or just watching) had its relay
	// torn down -> browser saw "Relay connection closed (WebSocket 1005)".
	sessCtx, cancelSess := context.WithCancel(s.ctx)
	defer cancelSess()
	act := newRelayActivity()

	done := make(chan struct{})
	var once sync.Once
	var endReason string
	finish := func(reason string) {
		once.Do(func() {
			endReason = reason
			close(done)
		})
	}

	go func() {
		err := copyTCPFramesToWS(sessCtx, tcpConn, ws, paceWS, idle, act)
		finish("tcp->ws: " + errString(err))
	}()
	go func() {
		err := copyWSToTCPFrames(sessCtx, ws, tcpConn, paceTCP, idle, act)
		finish("ws->tcp: " + errString(err))
	}()
	go act.watchdog(sessCtx, idle, done, func() { finish("idle timeout (no traffic either direction)") })

	<-done
	cancelSess()
	log.Printf("[relay] Mixed session %s ending: %s", relayUUIDLogID(uuid), endReason)

	if s.onRelayEnd != nil {
		s.onRelayEnd(uuid)
	}

	tcpConn.Close()
	_ = ws.Close(websocket.StatusNormalClosure, "")

	if s.bwLimiter != nil {
		s.bwLimiter.SessionDone()
		s.bwLimiter.SessionDone()
	}

	s.ActiveSessions.Add(-1)
	log.Printf("[relay] Session ended: UUID %s (active: %d)", relayUUIDLogID(uuid), s.ActiveSessions.Load())
}

// copyTCPFramesToWS reads BytesCodec frames from TCP and writes each payload
// as a single WebSocket binary message. Reads have no per-read deadline; the
// session watchdog closes the connection when the whole session is idle.
func copyTCPFramesToWS(ctx context.Context, tcp net.Conn, ws *websocket.Conn, pace io.Writer, idle time.Duration, act *relayActivity) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		payload, err := codec.ReadRawBytesMax(tcp, 0, codec.MaxPeerFrameSize)
		if err != nil {
			return err
		}
		act.touch()
		if pace != nil && len(payload) > 0 {
			_, _ = pace.Write(payload)
		}
		writeCtx, cancel := context.WithTimeout(ctx, config.RelayIdleTimeout)
		err = ws.Write(writeCtx, websocket.MessageBinary, payload)
		cancel()
		if err != nil {
			return err
		}
		act.touch()
	}
}

// copyWSToTCPFrames reads WebSocket binary messages and writes each as a
// BytesCodec-framed TCP payload.
func copyWSToTCPFrames(ctx context.Context, ws *websocket.Conn, tcp net.Conn, pace io.Writer, idle time.Duration, act *relayActivity) error {
	for {
		typ, data, err := ws.Read(ctx)
		if err != nil {
			return err
		}
		act.touch()
		if typ != websocket.MessageBinary {
			continue
		}
		if pace != nil && len(data) > 0 {
			_, _ = pace.Write(data)
		}
		if err := tcp.SetWriteDeadline(time.Now().Add(config.RelayIdleTimeout)); err != nil {
			return err
		}
		if err := codec.WriteRawBytesMax(tcp, data, codec.MaxPeerFrameSize); err != nil {
			_ = tcp.SetWriteDeadline(time.Time{})
			return err
		}
		_ = tcp.SetWriteDeadline(time.Time{})
		act.touch()
	}
}

// relaySessionIdleTimeout closes a mixed/WS relay session only after BOTH
// directions have been silent this long. The viewer can legitimately be silent
// for minutes (password prompt, view-only watching a static screen), and dead
// peers are already detected by TCP/WebSocket close. Writes still use the
// short config.RelayIdleTimeout via the per-write deadline below.
const relaySessionIdleTimeout = 10 * time.Minute

// relayActivity tracks the last time any byte moved in either direction.
type relayActivity struct{ last atomic.Int64 }

func newRelayActivity() *relayActivity {
	a := &relayActivity{}
	a.touch()
	return a
}

func (a *relayActivity) touch() { a.last.Store(time.Now().UnixNano()) }

func (a *relayActivity) idleFor() time.Duration {
	return time.Since(time.Unix(0, a.last.Load()))
}

// watchdog calls onIdle once the session has been silent in BOTH directions
// for longer than idle.
func (a *relayActivity) watchdog(ctx context.Context, idle time.Duration, done <-chan struct{}, onIdle func()) {
	tick := idle / 4
	if tick < 50*time.Millisecond {
		tick = 50 * time.Millisecond
	}
	if tick > 5*time.Second {
		tick = 5 * time.Second
	}
	t := time.NewTicker(tick)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-done:
			return
		case <-t.C:
			if a.idleFor() > idle {
				onIdle()
				return
			}
		}
	}
}

func errString(err error) string {
	if err == nil {
		return "eof"
	}
	return err.Error()
}
