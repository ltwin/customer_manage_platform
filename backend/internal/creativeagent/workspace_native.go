//go:build !cgprototype

package creativeagent

import _ "embed"

//go:embed instructions/base.md
var assistantInstruction string

func agentToolDefinitions() []agentToolDefinition { return canvasToolDefinitions() }
