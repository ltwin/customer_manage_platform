package creativemedia

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestExpiredTileTicketRejectedBeforeStorage(t *testing.T) {
	s := Service{tickets: ticketSigner{key: []byte("test-only-32-bytes-for-signature")}}
	for _, c := range []ticketClaims{
		{Account: "a", Revision: "tile", Purpose: "image_tile", ExpiresAt: time.Now().Unix()},
		{Account: "a", Revision: "tile", Purpose: "display", ExpiresAt: time.Now().Add(time.Minute).Unix()},
	} {
		_, _, err := s.OpenTile(context.Background(), func(string) store.AccountScope {
			t.Fatal("invalid ticket reached storage")
			return store.AccountScope{}
		}, "tile", s.tickets.sign(c))
		if !errors.Is(err, ErrTicket) {
			t.Fatal(err)
		}
	}
}
