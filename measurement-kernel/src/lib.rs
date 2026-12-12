//! Machinery-only measurement kernel primitives. Nothing in this crate is
//! scientific evidence, inference machinery, or proof of host/hypervisor honesty.

pub mod capability;
pub mod controlled_fs;
pub mod cpu;
pub mod custody;
pub mod error;
pub mod fixture_epoch;
pub mod inventory;
pub mod json;
pub mod row;
pub mod schema;
pub mod seal;
pub mod sha256;
pub mod witness;
pub mod world;
