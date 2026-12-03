import * as path from 'path'
import {jest, describe, test, expect, beforeEach} from '@jest/globals'

// Mock @actions/github before importing modules that use it
jest.unstable_mockModule('@actions/github', () => ({
  context: {
    repo: {
      owner: 'actions',
      repo: 'toolkit'
    },
    runId: 123,
    serverUrl: 'https://github.com'
  },
  getOctokit: jest.fn()
}))

// Mock @actions/core
jest.unstable_mockModule('@actions/core', () => ({
  getInput: jest.fn(),
  getBooleanInput: jest.fn(),
  setOutput: jest.fn(),
  setFailed: jest.fn(),
  setSecret: jest.fn(),
  info: jest.fn(),
  warning: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
  notice: jest.fn(),
  startGroup: jest.fn(),
  endGroup: jest.fn(),
  isDebug: jest.fn(() => false),
  getState: jest.fn(),
  saveState: jest.fn(),
  exportVariable: jest.fn(),
  addPath: jest.fn(),
  group: jest.fn((name: string, fn: () => Promise<unknown>) => fn()),
  toPlatformPath: jest.fn((p: string) => p),
  toWin32Path: jest.fn((p: string) => p),
  toPosixPath: jest.fn((p: string) => p)
}))

// Mock fs/promises
const actualFsPromises = await import('fs/promises')
jest.unstable_mockModule('fs/promises', () => ({
  ...actualFsPromises,
  mkdtemp: jest
    .fn<() => Promise<string>>()
    .mockResolvedValue('/tmp/merge-artifact'),
  rm: jest.fn<() => Promise<void>>().mockResolvedValue(undefined)
}))

// Mock shared search module
const mockFindFilesToUpload =
  jest.fn<() => Promise<{filesToUpload: string[]; rootDirectory: string}>>()
jest.unstable_mockModule('../src/shared/search.js', () => ({
  findFilesToUpload: mockFindFilesToUpload
}))

// Dynamic imports after mocking
const core = await import('@actions/core')
const artifact = await import('@actions/artifact')
const fsPromises = await import('fs/promises')
const {run} = await import('../src/merge/merge-artifacts.js')
const {Inputs} = await import('../src/merge/constants.js')

const fixtures = {
  artifactName: 'my-merged-artifact',
  tmpDirectory: '/tmp/merge-artifact',
  filesToUpload: [
    '/some/artifact/path/file-a.txt',
    '/some/artifact/path/file-b.txt',
    '/some/artifact/path/file-c.txt'
  ],
  artifacts: [
    {
      name: 'my-artifact-a',
      id: 1,
      size: 100,
      createdAt: new Date('2024-01-01T00:00:00Z')
    },
    {
      name: 'my-artifact-b',
      id: 2,
      size: 100,
      createdAt: new Date('2024-01-01T00:00:00Z')
    },
    {
      name: 'my-artifact-c',
      id: 3,
      size: 100,
      createdAt: new Date('2024-01-01T00:00:00Z')
    }
  ],
  mergedArtifact: {
    name: 'my-merged-artifact',
    id: 10,
    size: 300,
    createdAt: new Date('2024-01-02T00:00:00Z')
  },
  recoveryArtifact: {
    name: 'my-merged-artifact-merge-recovery',
    id: 12,
    size: 300,
    createdAt: new Date('2024-01-03T00:00:00Z')
  }
}

const mockInputs = (
  overrides?: Partial<{[K in (typeof Inputs)[keyof typeof Inputs]]?: any}>
) => {
  const inputs: Record<string, any> = {
    [Inputs.Name]: 'my-merged-artifact',
    [Inputs.Pattern]: '*',
    [Inputs.SeparateDirectories]: false,
    [Inputs.RetentionDays]: 0,
    [Inputs.CompressionLevel]: 6,
    [Inputs.DeleteMerged]: false,
    ...overrides
  }

  ;(core.getInput as jest.Mock<typeof core.getInput>).mockImplementation(
    (name: string) => {
      return inputs[name]
    }
  )
  ;(
    core.getBooleanInput as jest.Mock<typeof core.getBooleanInput>
  ).mockImplementation((name: string) => {
    return inputs[name]
  })

  return inputs
}

describe('merge', () => {
  beforeEach(async () => {
    mockInputs()
    jest.clearAllMocks()

    jest
      .spyOn(artifact.default, 'listArtifacts')
      .mockResolvedValue({artifacts: fixtures.artifacts})

    jest.spyOn(artifact.default, 'downloadArtifact').mockResolvedValue({
      downloadPath: fixtures.tmpDirectory
    })

    mockFindFilesToUpload.mockResolvedValue({
      filesToUpload: fixtures.filesToUpload,
      rootDirectory: fixtures.tmpDirectory
    })

    jest.spyOn(artifact.default, 'uploadArtifact').mockResolvedValue({
      size: 123,
      id: 1337
    })

    jest
      .spyOn(artifact.default, 'deleteArtifact')
      .mockImplementation(async (artifactName: string) => {
        const found = fixtures.artifacts.find(a => a.name === artifactName)
        return {id: found?.id ?? 1337}
      })
  })

  test('merges artifacts', async () => {
    await run()

    for (const a of fixtures.artifacts) {
      expect(artifact.default.downloadArtifact).toHaveBeenCalledWith(a.id, {
        path: fixtures.tmpDirectory
      })
    }

    expect(artifact.default.uploadArtifact).toHaveBeenCalledWith(
      fixtures.artifactName,
      fixtures.filesToUpload,
      fixtures.tmpDirectory,
      {compressionLevel: 6}
    )
  })

  test('fails if no artifacts found', async () => {
    mockInputs({[Inputs.Pattern]: 'this-does-not-match'})

    await expect(run()).rejects.toThrow()

    expect(artifact.default.uploadArtifact).not.toHaveBeenCalled()
    expect(artifact.default.downloadArtifact).not.toHaveBeenCalled()
  })

  test('supports custom compression level', async () => {
    mockInputs({
      [Inputs.CompressionLevel]: 2
    })

    await run()

    expect(artifact.default.uploadArtifact).toHaveBeenCalledWith(
      fixtures.artifactName,
      fixtures.filesToUpload,
      fixtures.tmpDirectory,
      {compressionLevel: 2}
    )
  })

  test('supports custom retention days', async () => {
    mockInputs({
      [Inputs.RetentionDays]: 7
    })

    await run()

    expect(artifact.default.uploadArtifact).toHaveBeenCalledWith(
      fixtures.artifactName,
      fixtures.filesToUpload,
      fixtures.tmpDirectory,
      {retentionDays: 7, compressionLevel: 6}
    )
  })

  test('supports deleting artifacts after merge', async () => {
    mockInputs({
      [Inputs.DeleteMerged]: true
    })

    await run()

    for (const a of fixtures.artifacts) {
      expect(artifact.default.deleteArtifact).toHaveBeenCalledWith(a.name)
    }
  })

  test('succeeds when a merge was already completed', async () => {
    const mergedArtifact = {
      ...fixtures.mergedArtifact,
      digest: 'sha256:merged'
    }
    jest
      .spyOn(artifact.default, 'listArtifacts')
      .mockResolvedValue({artifacts: [mergedArtifact]})

    await run()

    expect(artifact.default.uploadArtifact).not.toHaveBeenCalled()
    expect(artifact.default.downloadArtifact).not.toHaveBeenCalled()
    expect(artifact.default.deleteArtifact).not.toHaveBeenCalled()
    expect(core.setOutput).toHaveBeenCalledWith(
      'artifact-id',
      mergedArtifact.id
    )
    expect(core.setOutput).toHaveBeenCalledWith(
      'artifact-digest',
      mergedArtifact.digest
    )
    expect(core.setOutput).toHaveBeenCalledWith(
      'artifact-url',
      `https://github.com/actions/toolkit/actions/runs/123/artifacts/${mergedArtifact.id}`
    )
  })

  test('deletes stale inputs without uploading an existing merge', async () => {
    mockInputs({
      [Inputs.DeleteMerged]: true
    })
    jest.spyOn(artifact.default, 'listArtifacts').mockResolvedValue({
      artifacts: [...fixtures.artifacts, fixtures.mergedArtifact]
    })

    await run()

    expect(artifact.default.uploadArtifact).not.toHaveBeenCalled()
    for (const a of fixtures.artifacts) {
      expect(artifact.default.deleteArtifact).toHaveBeenCalledWith(a.name)
    }
  })

  test('deletes all duplicate inputs from earlier attempts', async () => {
    mockInputs({
      [Inputs.DeleteMerged]: true
    })
    const duplicate = {...fixtures.artifacts[0], id: 4}
    jest.spyOn(artifact.default, 'listArtifacts').mockResolvedValue({
      artifacts: [duplicate, ...fixtures.artifacts, fixtures.mergedArtifact]
    })

    await run()

    expect(
      artifact.default.deleteArtifact as jest.MockedFunction<
        typeof artifact.default.deleteArtifact
      >
    ).toHaveBeenCalledTimes(fixtures.artifacts.length + 1)
    expect(artifact.default.deleteArtifact).toHaveBeenCalledWith(
      fixtures.artifacts[0].name
    )
  })

  test('replaces an existing merge when inputs are newer', async () => {
    const newArtifact = {...fixtures.artifacts[0], id: 11}
    jest.spyOn(artifact.default, 'listArtifacts').mockResolvedValue({
      artifacts: [newArtifact, fixtures.artifacts[1], fixtures.mergedArtifact]
    })
    jest
      .spyOn(artifact.default, 'deleteArtifact')
      .mockResolvedValue({id: fixtures.mergedArtifact.id})

    await run()

    expect(artifact.default.downloadArtifact).toHaveBeenCalledWith(
      fixtures.mergedArtifact.id,
      {path: fixtures.tmpDirectory}
    )
    expect(artifact.default.downloadArtifact).toHaveBeenCalledWith(
      newArtifact.id,
      {
        path: fixtures.tmpDirectory
      }
    )
    expect(artifact.default.downloadArtifact).not.toHaveBeenCalledWith(
      fixtures.artifacts[1].id,
      expect.anything()
    )
    expect(artifact.default.deleteArtifact).toHaveBeenCalledWith(
      fixtures.mergedArtifact.name
    )
    expect(artifact.default.uploadArtifact).toHaveBeenNthCalledWith(
      1,
      fixtures.recoveryArtifact.name,
      fixtures.filesToUpload,
      fixtures.tmpDirectory,
      {compressionLevel: 6}
    )
    expect(artifact.default.uploadArtifact).toHaveBeenNthCalledWith(
      2,
      fixtures.artifactName,
      fixtures.filesToUpload,
      fixtures.tmpDirectory,
      {compressionLevel: 6}
    )
    expect(
      (
        artifact.default.deleteArtifact as jest.MockedFunction<
          typeof artifact.default.deleteArtifact
        >
      ).mock.invocationCallOrder.find(
        (_, index) =>
          (
            artifact.default.deleteArtifact as jest.MockedFunction<
              typeof artifact.default.deleteArtifact
            >
          ).mock.calls[index][0] === fixtures.mergedArtifact.name
      )
    ).toBeLessThan(
      (
        artifact.default.uploadArtifact as jest.MockedFunction<
          typeof artifact.default.uploadArtifact
        >
      ).mock.invocationCallOrder[1]
    )
  })

  test('retains a recovery artifact when replacement upload fails', async () => {
    const newArtifact = {...fixtures.artifacts[0], id: 11}
    jest.spyOn(artifact.default, 'listArtifacts').mockResolvedValue({
      artifacts: [newArtifact, fixtures.mergedArtifact]
    })
    jest
      .spyOn(artifact.default, 'uploadArtifact')
      .mockResolvedValueOnce({size: 123, id: fixtures.recoveryArtifact.id})
      .mockRejectedValueOnce(new Error('Upload failed'))

    await expect(run()).rejects.toThrow('Upload failed')

    expect(artifact.default.uploadArtifact).toHaveBeenNthCalledWith(
      1,
      fixtures.recoveryArtifact.name,
      fixtures.filesToUpload,
      fixtures.tmpDirectory,
      {compressionLevel: 6}
    )
    expect(artifact.default.deleteArtifact).toHaveBeenCalledWith(
      fixtures.mergedArtifact.name
    )
    expect(artifact.default.deleteArtifact).not.toHaveBeenCalledWith(
      fixtures.recoveryArtifact.name
    )
  })

  test('restores a merged artifact from recovery after an interrupted retry', async () => {
    mockInputs({
      [Inputs.DeleteMerged]: true
    })
    jest.spyOn(artifact.default, 'listArtifacts').mockResolvedValue({
      artifacts: [fixtures.recoveryArtifact, fixtures.artifacts[0]]
    })

    await run()

    expect(artifact.default.downloadArtifact).toHaveBeenCalledWith(
      fixtures.recoveryArtifact.id,
      {path: fixtures.tmpDirectory}
    )
    expect(artifact.default.uploadArtifact).toHaveBeenCalledTimes(1)
    expect(artifact.default.uploadArtifact).toHaveBeenCalledWith(
      fixtures.artifactName,
      fixtures.filesToUpload,
      fixtures.tmpDirectory,
      {compressionLevel: 6}
    )
    expect(artifact.default.deleteArtifact).toHaveBeenCalledWith(
      fixtures.recoveryArtifact.name
    )
  })

  test('clears rerun directories before downloading replacements', async () => {
    mockInputs({
      [Inputs.SeparateDirectories]: true
    })
    const newArtifact = {...fixtures.artifacts[0], id: 11}
    jest.spyOn(artifact.default, 'listArtifacts').mockResolvedValue({
      artifacts: [newArtifact, fixtures.mergedArtifact]
    })

    await run()

    const mockRm = fsPromises.rm as jest.MockedFunction<typeof fsPromises.rm>
    const producerDirectory = path.join(fixtures.tmpDirectory, newArtifact.name)
    const clearCallIndex = mockRm.mock.calls.findIndex(
      ([directory]) => directory === producerDirectory
    )
    expect(clearCallIndex).toBeGreaterThanOrEqual(0)
    expect(mockRm.mock.calls[clearCallIndex][1]).toEqual({
      recursive: true,
      force: true
    })
    const downloadMock = artifact.default
      .downloadArtifact as jest.MockedFunction<
      typeof artifact.default.downloadArtifact
    >
    const replacementCallIndex = downloadMock.mock.calls.findIndex(
      ([id]) => id === newArtifact.id
    )
    expect(mockRm.mock.invocationCallOrder[clearCallIndex]).toBeLessThan(
      downloadMock.mock.invocationCallOrder[replacementCallIndex]
    )
  })

  test('ignores missing artifacts while deleting merged inputs', async () => {
    mockInputs({
      [Inputs.DeleteMerged]: true
    })
    jest
      .spyOn(artifact.default, 'deleteArtifact')
      .mockRejectedValue(
        new Error(
          'Failed to DeleteArtifact: Received non-retryable error: Failed request: (404) Not Found'
        )
      )

    await expect(run()).resolves.toBeUndefined()
  })

  test('fails on unexpected errors while deleting merged inputs', async () => {
    mockInputs({
      [Inputs.DeleteMerged]: true
    })
    jest
      .spyOn(artifact.default, 'deleteArtifact')
      .mockRejectedValue(new Error('Service unavailable'))

    await expect(run()).rejects.toThrow('Service unavailable')
  })
})
