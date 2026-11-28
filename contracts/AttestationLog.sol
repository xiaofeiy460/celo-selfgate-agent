// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title AttestationLog — timestamped attestations by Self-verified agents
/// @notice The SelfGate Agent service writes one event per job: a verified
///         agent (checked off-chain against the Self Agent ID registry before
///         the job is accepted) asked this service to timestamp a digest.
///         The event log is the product: permanent, public, and verifiable by
///         anyone on Celoscan — `requester` is the verified agent's address,
///         `digest` is the keccak256 of the attested content, `metadataURI`
///         optionally points at the content. Only the service's agent wallet
///         (the deployer) can write, so every record in this log passed the
///         Self gate first.
contract AttestationLog {
    /// @notice The SelfGate agent wallet — the only writer.
    address public immutable agent;

    event Attested(
        address indexed requester,
        bytes32 indexed digest,
        string metadataURI,
        uint256 timestamp
    );

    constructor() {
        agent = msg.sender;
    }

    /// @notice Record an attestation for a Self-verified requester.
    /// @param requester The verified agent's address (checked by the service
    ///        against the Self Agent ID registry before this call is made).
    /// @param digest keccak256 of the attested message or document.
    /// @param metadataURI Optional pointer to the attested content (may be "").
    function attestFor(address requester, bytes32 digest, string calldata metadataURI) external {
        require(msg.sender == agent, "AttestationLog: only the SelfGate agent");
        emit Attested(requester, digest, metadataURI, block.timestamp);
    }
}
