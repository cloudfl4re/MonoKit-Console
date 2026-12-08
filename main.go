package main

import (
	"embed"
	"io/fs"
	"log"

	"monokit-console/internal/app"
)

//go:embed all:frontend/dist
var embeddedFrontend embed.FS

func main() {
	sub, err := fs.Sub(embeddedFrontend, "frontend/dist")
	if err != nil {
		log.Fatal(err)
	}
	if err := app.Run(sub); err != nil {
		log.Fatal(err)
	}
}
