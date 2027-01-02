// Local desktop harness for the embedded Android WhatsApp engine.
//
//   cd android-engine && go run ./cmd/devserver -data ./.devdata -port 18457
package main

import (
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"mysmartstore/waengine"
)

func main() {
	dataDir := flag.String("data", "./.devdata", "engine data directory")
	port := flag.Int("port", 18457, "local HTTP port")
	token := flag.String("token", "", "optional local auth token")
	flag.Parse()

	if errMsg := waengine.StartServer(*dataDir, int32(*port), *token); errMsg != "" {
		fmt.Fprintln(os.Stderr, "engine failed:", errMsg)
		os.Exit(1)
	}
	fmt.Printf("waengine dev server listening on http://127.0.0.1:%d\n", *port)

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	<-sig
	waengine.StopServer()
}
