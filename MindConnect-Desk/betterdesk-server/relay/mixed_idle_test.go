package relay

import (
	"context"
	"fmt"
	"net"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/unitronix/betterdesk-server/codec"
	"github.com/unitronix/betterdesk-server/config"
	pb "github.com/unitronix/betterdesk-server/proto"
	"google.golang.org/protobuf/proto"
)

// A mixed TCP<->WS session where only one direction carries traffic must stay
// up past RelayIdleTimeout (regression: Web Remote "Relay connection closed
// (WebSocket 1005)" after ~30s of no viewer input).
func TestMixedRelayOneWayTrafficSurvivesIdle(t *testing.T) {
	if testing.Short() {
		t.Skip("long")
	}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	cfg := config.DefaultConfig()
	cfg.RelayPort = port
	srv := New(cfg)
	ctx := t.Context()
	if err := srv.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer srv.Stop()
	time.Sleep(200 * time.Millisecond)

	uuid := "mixed-idle-uuid-1"
	authorizeTestRelayPair(t, uuid)
	rr, _ := proto.Marshal(&pb.RendezvousMessage{Union: &pb.RendezvousMessage_RequestRelay{RequestRelay: &pb.RequestRelay{Uuid: uuid, Id: "t"}}})

	tcp, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		t.Fatal(err)
	}
	defer tcp.Close()
	if err := codec.WriteRawBytesMax(tcp, rr, codec.MaxPeerFrameSize); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	ws, _, err := websocket.Dial(ctx, fmt.Sprintf("ws://127.0.0.1:%d/", cfg.WSRelayPort()), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	if err := ws.Write(ctx, websocket.MessageBinary, rr); err != nil {
		t.Fatal(err)
	}

	// WS side (device) streams; TCP side (viewer) stays silent.
	deadline := time.Now().Add(config.RelayIdleTimeout + 8*time.Second) // old per-direction deadline was 30s
	n := 0
	for time.Now().Before(deadline) {
		wctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		err := ws.Write(wctx, websocket.MessageBinary, []byte{1, 2, 3, byte(n)})
		cancel()
		if err != nil {
			t.Fatalf("ws write after %d msgs: %v", n, err)
		}
		got, err := codec.ReadRawBytesMax(tcp, 3*time.Second, codec.MaxPeerFrameSize)
		if err != nil {
			t.Fatalf("tcp read after %d msgs: %v", n, err)
		}
		if len(got) != 4 || got[3] != byte(n) {
			t.Fatalf("bad payload %v", got)
		}
		n++
		time.Sleep(time.Second)
	}
	// And the silent side can still talk after the long silence.
	if err := codec.WriteRawBytesMax(tcp, []byte{9}, codec.MaxPeerFrameSize); err != nil {
		t.Fatal(err)
	}
	rctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if _, d, err := ws.Read(rctx); err != nil || len(d) != 1 || d[0] != 9 {
		t.Fatalf("reverse after silence: %v %v", d, err)
	}
}

// Both sides silent (viewer sitting at the password prompt) for longer than
// the old 30s deadline must not tear down the relay.
func TestMixedRelayBothSilentPastOldIdle(t *testing.T) {
	if testing.Short() {
		t.Skip("long")
	}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	cfg := config.DefaultConfig()
	cfg.RelayPort = port
	srv := New(cfg)
	ctx := t.Context()
	if err := srv.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer srv.Stop()
	time.Sleep(200 * time.Millisecond)
	uuid := "mixed-idle-uuid-2"
	authorizeTestRelayPair(t, uuid)
	rr, _ := proto.Marshal(&pb.RendezvousMessage{Union: &pb.RendezvousMessage_RequestRelay{RequestRelay: &pb.RequestRelay{Uuid: uuid, Id: "t"}}})
	tcp, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		t.Fatal(err)
	}
	defer tcp.Close()
	_ = codec.WriteRawBytesMax(tcp, rr, codec.MaxPeerFrameSize)
	time.Sleep(100 * time.Millisecond)
	ws, _, err := websocket.Dial(ctx, fmt.Sprintf("ws://127.0.0.1:%d/", cfg.WSRelayPort()), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	_ = ws.Write(ctx, websocket.MessageBinary, rr)
	time.Sleep(config.RelayIdleTimeout + 5*time.Second)
	if err := ws.Write(ctx, websocket.MessageBinary, []byte{7}); err != nil {
		t.Fatalf("ws write after silence: %v", err)
	}
	got, err := codec.ReadRawBytesMax(tcp, 3*time.Second, codec.MaxPeerFrameSize)
	if err != nil || len(got) != 1 || got[0] != 7 {
		t.Fatalf("tcp read after silence: %v %v", got, err)
	}
}
