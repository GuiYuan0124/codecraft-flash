package flash

type DeviceDigest struct {
	Region
	MD5 string `json:"md5"`
}
type NativeResult struct {
	Chip                string         `json:"chip,omitempty"`
	FrameRetries        int            `json:"frameRetries"`
	RangeReplays        int            `json:"rangeReplays"`
	PrepareMs           float64        `json:"prepareMs"`
	ConnectionRetries   int            `json:"connectionRetries"`
	Operation           string         `json:"operation"`
	SkippedBytes        int            `json:"skippedBytes"`
	PreservedBytes      int            `json:"preservedBytes"`
	SkippedRanges       []DeviceDigest `json:"skippedRanges"`
	CompareMs           float64        `json:"compareMs"`
	ProgrammedBytes     int            `json:"programmedBytes"`
	ReadbackRetries     int            `json:"readbackRetries"`
	ReadbackBauds       []int          `json:"readbackBauds,omitempty"`
	ReadbackBlocks      []int          `json:"readbackBlockBytes,omitempty"`
	ReadbackBytes       int            `json:"readbackBytes"`
	ReadbackMs          float64        `json:"readbackMs"`
	EffectiveBlockBytes int            `json:"effectiveBlockBytes"`
	Plan
	Status          string         `json:"status"`
	Backend         string         `json:"backend"`
	CapacityBytes   int            `json:"capacityBytes"`
	Digests         []DeviceDigest `json:"digests"`
	CompressedBytes int            `json:"compressedBytes"`
	Retries         int            `json:"retries"`
	ConnectMs       float64        `json:"connectMs"`
	WriteMs         float64        `json:"writeMs"`
	VerifyMs        float64        `json:"verifyMs"`
	ElapsedMs       float64        `json:"elapsedMs"`
}

// Progress reports confirmed interval bytes and an estimated overall work percentage.
type Progress struct {
	Stage          string `json:"stage"`
	CompletedBytes int    `json:"completedBytes"`
	StageBytes     int    `json:"stageBytes"` // Confirmed bytes in the active phase.
	TotalBytes     int    `json:"totalBytes"` // Selected bytes, or zero for an unmetered phase.
	Percent        int    `json:"percent"`    // Includes acknowledged frames in the active interval. Reaches 100 after reset.
	Retries        int    `json:"retries"`
}
