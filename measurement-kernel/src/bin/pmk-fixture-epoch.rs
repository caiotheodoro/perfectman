use perfectman_measurement_kernel::error::InvalidationReason;
use perfectman_measurement_kernel::fixture_epoch::{
    run_fixture_epoch, Expectation, FixtureEpochConfig,
};
use std::path::PathBuf;

fn usage() -> ! {
    eprintln!(
        "usage: pmk-fixture-epoch --schema-dir DIR --inventory FILE --script FILE --out DIR --backend fixture --expect pass|attack:<typed-reason>"
    );
    std::process::exit(2)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut schema_dir = None;
    let mut inventory = None;
    let mut script = None;
    let mut out = None;
    let mut backend = None;
    let mut expect = None;
    let mut index = 0;
    while index < args.len() {
        let flag = args[index].as_str();
        if index + 1 >= args.len() {
            usage();
        }
        let value = args[index + 1].clone();
        match flag {
            "--schema-dir" => schema_dir = Some(PathBuf::from(value)),
            "--inventory" => inventory = Some(PathBuf::from(value)),
            "--script" => script = Some(PathBuf::from(value)),
            "--out" => out = Some(PathBuf::from(value)),
            "--backend" => backend = Some(value),
            "--expect" => expect = Some(value),
            _ => usage(),
        }
        index += 2;
    }
    let expectation = match expect.as_deref() {
        Some("pass") => Expectation::Pass,
        Some(value) if value.starts_with("attack:") => {
            let reason = InvalidationReason::parse(&value[7..]).unwrap_or_else(|| {
                eprintln!("unknown typed invalidation reason: {}", &value[7..]);
                std::process::exit(2)
            });
            Expectation::Attack(reason)
        }
        _ => usage(),
    };
    let config = FixtureEpochConfig {
        schema_dir: schema_dir.unwrap_or_else(|| usage()),
        inventory_path: inventory.unwrap_or_else(|| usage()),
        script_path: script.unwrap_or_else(|| usage()),
        output_root: out.unwrap_or_else(|| usage()),
        backend: backend.unwrap_or_else(|| usage()),
        expect: expectation,
    };
    match run_fixture_epoch(&config) {
        Ok(summary) if summary.expectation_met => {
            println!(
                "fixture-epoch-machinery-only outcome={} sealType={} scientificAdmissibility=machinery-only-never-measurement",
                summary.outcome, summary.seal_type
            );
        }
        Ok(summary) => {
            eprintln!(
                "fixture epoch completed but expectation was not met: outcome={} observed={:?}",
                summary.outcome, summary.observed_invalidation
            );
            std::process::exit(1);
        }
        Err(error) => {
            eprintln!("fixture epoch machinery error: {error}");
            std::process::exit(1);
        }
    }
}
