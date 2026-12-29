import Feature from '../src/models/Feature';
import FeatureSegmentRule from '../src/models/FeatureSegmentRule';
import Analytics from '../src/utils/analytics';
import { EventType } from '../src/utils/analyticsrecord';
import Metering from '../src/utils/metering';
import { setCache } from '../src/models/Cache';

const FEATURE_ID = 'gf-1';
const ROLLOUT_ID = 'rid-1';
const SEGMENT_ROLLOUT_ID = 'seg-rid-1';
const PERCENTAGE = 30;

const makeFeature = (overrides: Partial<ConstructorParameters<typeof Feature>[0]> = {}): Feature => new Feature({
    name: 'Guarded Feature',
    feature_id: FEATURE_ID,
    type: 'BOOLEAN',
    enabled_value: true,
    disabled_value: false,
    enabled: true,
    rollout_type: 'GUARDED',
    rollout_percentage: PERCENTAGE,
    rollout_id: ROLLOUT_ID,
    segment_rules: [],
    metric_map: { purchase: [{ id: 'm1', type: 'count' }] },
    ...overrides,
});

describe('guarded rollout', () => {
    let addMetric: jest.SpyInstance;
    let addMetering: jest.SpyInstance;

    beforeEach(() => {
        setCache({}, {}, {}, {});
        addMetric = jest.spyOn(Analytics.getInstance(), 'addMetric').mockImplementation(() => undefined);
        addMetering = jest.spyOn(Metering.getInstance(), 'addMetering').mockImplementation(() => undefined);
    });

    afterEach(() => {
        addMetric.mockRestore();
        addMetering.mockRestore();
        Analytics.getInstance().stop();
    });

    test('reads guarded rollout data and metric map', () => {
        const feature = makeFeature();
        expect(feature.getRolloutId()).toBe(ROLLOUT_ID);
        expect(feature.getMetricMap()).toEqual({ purchase: [{ id: 'm1', type: 'count' }] });
    });

    test('serves target and records guarded evaluation for target entity', () => {
        expect(makeFeature().getCurrentValue('u17')).toBe(true);
        expect(addMetric).toHaveBeenCalledWith(
            expect.objectContaining({ rollout_id: ROLLOUT_ID, entity_id: 'u17', value_served: 'target' }),
            EventType.GUARDED_EVALUATION,
        );
    });

    test('serves original and records guarded evaluation for original entity', () => {
        expect(makeFeature().getCurrentValue('u1')).toBe(false);
        expect(addMetric).toHaveBeenCalledWith(
            expect.objectContaining({ rollout_id: ROLLOUT_ID, entity_id: 'u1', value_served: 'original' }),
            EventType.GUARDED_EVALUATION,
        );
    });

    test('does not record evaluation outside target and original ranges', () => {
        expect(makeFeature().getCurrentValue('u2')).toBe(false);
        expect(addMetric).not.toHaveBeenCalled();
    });

    test('does not record evaluation when the feature is disabled', () => {
        expect(makeFeature({ enabled: false }).getCurrentValue('u17')).toBe(false);
        expect(addMetric).not.toHaveBeenCalled();
    });

    test('records guarded metric for a target entity', () => {
        makeFeature().track('purchase', 'u17');
        expect(addMetric).toHaveBeenCalledWith(
            expect.objectContaining({ rollout_id: ROLLOUT_ID, entity_id: 'u17', event_key: 'purchase', value_served: 'target' }),
            EventType.GUARDED_METRIC,
        );
    });

    test('skips unknown metric events and entities outside both ranges', () => {
        makeFeature().track('unknown', 'u17');
        makeFeature().track('purchase', 'u2');
        expect(addMetric).not.toHaveBeenCalled();
    });

    describe('track() input validation', () => {
        test('rejects empty string entityId', () => {
            makeFeature().track('purchase', '');
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('rejects whitespace-only entityId', () => {
            makeFeature().track('purchase', '   ');
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('rejects empty string eventKey', () => {
            makeFeature().track('', 'u17');
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('rejects whitespace-only eventKey', () => {
            makeFeature().track('  ', 'u17');
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('rejects non-string entityId', () => {
            (makeFeature() as any).track('purchase', 123);
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('rejects non-string eventKey', () => {
            (makeFeature() as any).track(42, 'u17');
            expect(addMetric).not.toHaveBeenCalled();
        });
    });

    test('uses a guarded segment rollout for tracking and evaluation', () => {
        const feature = makeFeature({
            rollout_type: 'MANUAL',
            rollout_id: null,
            rollout_percentage: 100,
            segment_rules: [new FeatureSegmentRule({
                rules: [{ segments: ['segment-1'] }],
                value: '$default',
                order: 1,
                rollout_type: 'GUARDED',
                rollout_percentage: PERCENTAGE,
                rollout_id: SEGMENT_ROLLOUT_ID,
            })],
        });
        setCache({}, {}, {
            'segment-1': { evaluateRule: () => true } as never,
        }, {});
        expect(feature.getCurrentValue('u2', { role: 'admin' })).toBe(true);
        expect(addMetric).toHaveBeenCalledWith(
            expect.objectContaining({ rollout_id: SEGMENT_ROLLOUT_ID, value_served: 'target' }),
            EventType.GUARDED_EVALUATION,
        );
    });

    describe('track() with entityAttributes', () => {
        const RULE_MAP = { rule_purchase: [{ id: 'rm1', type: 'count' }] };
        const ATTRS = { role: 'admin' };
        const evaluateRule = jest.fn();
        const makeRule = (overrides: Partial<ConstructorParameters<typeof FeatureSegmentRule>[0]> = {}) => ({
            rules: [{ segments: ['segment-1'] }],
            value: '$default',
            order: 1,
            rollout_type: 'GUARDED',
            rollout_percentage: PERCENTAGE,
            rollout_id: SEGMENT_ROLLOUT_ID,
            metric_map: RULE_MAP,
            ...overrides,
        });
        const makeRuleFeature = (rules = [makeRule()], overrides = {}) => makeFeature({ segment_rules: rules, ...overrides });

        beforeEach(() => {
            evaluateRule.mockReset().mockReturnValue(true);
            setCache({}, {}, { 'segment-1': { evaluateRule } as never, 'segment-2': { evaluateRule: () => false } as never }, {});
        });

        test.each([['u2', 'target'], ['u0', 'original']])('matched guarded rule records %s as %s', (entity, served) => {
            makeRuleFeature().track('rule_purchase', entity, ATTRS);
            expect(addMetric).toHaveBeenCalledWith(
                { rollout_id: SEGMENT_ROLLOUT_ID, entity_id: entity, event_key: 'rule_purchase', metrics: RULE_MAP.rule_purchase, value_served: served },
                EventType.GUARDED_METRIC,
            );
        });

        test('matched guarded rule records nothing outside target and original ranges', () => {
            makeRuleFeature().track('rule_purchase', 'u1', ATTRS);
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('matched guarded rule does not use the flag-level metric map', () => {
            makeRuleFeature().track('purchase', 'u2', ATTRS);
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('matched guarded rule uses its own percentage, not $default from the flag', () => {
            makeRuleFeature([makeRule({ rollout_percentage: '$default' as never })]).track('rule_purchase', 'u2', ATTRS);
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('matched rule that is not guarded records nothing even if the flag is guarded', () => {
            makeRuleFeature([makeRule({ rollout_type: 'MANUAL' })]).track('purchase', 'u17', ATTRS);
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('matched rule without a metric map records nothing', () => {
            makeRuleFeature([makeRule({ metric_map: undefined })]).track('purchase', 'u2', ATTRS);
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('first matching rule by order wins', () => {
            const rules = [
                makeRule({ order: 2, rollout_id: 'second', metric_map: { rule_purchase: [{ id: 'second', type: 'count' }] } }),
                makeRule({ order: 1 }),
            ];
            makeRuleFeature(rules).track('rule_purchase', 'u2', ATTRS);
            expect(addMetric).toHaveBeenCalledWith(
                expect.objectContaining({ rollout_id: SEGMENT_ROLLOUT_ID }),
                EventType.GUARDED_METRIC,
            );
        });

        test('attributes matching no rule use the flag-level guarded rollout', () => {
            makeRuleFeature([makeRule({ rules: [{ segments: ['segment-2'] }] })]).track('purchase', 'u17', ATTRS);
            expect(addMetric).toHaveBeenCalledWith(
                expect.objectContaining({ rollout_id: ROLLOUT_ID, event_key: 'purchase', value_served: 'target' }),
                EventType.GUARDED_METRIC,
            );
        });

        test('attributes matching no rule record nothing when the flag is not guarded', () => {
            const feature = makeRuleFeature([makeRule({ rules: [{ segments: ['segment-2'] }] })], { rollout_type: 'MANUAL', rollout_id: null });
            feature.track('purchase', 'u17', ATTRS);
            expect(addMetric).not.toHaveBeenCalled();
        });

        test.each([[undefined], [{}]])('attributes %p never evaluate rules', (attrs) => {
            makeRuleFeature().track('purchase', 'u17', attrs);
            expect(evaluateRule).not.toHaveBeenCalled();
            expect(addMetric).toHaveBeenCalledWith(expect.objectContaining({ rollout_id: ROLLOUT_ID }), EventType.GUARDED_METRIC);
        });

        test.each([['text'], [['a']], [42]])('invalid attributes %p record nothing', (attrs) => {
            makeRuleFeature().track('purchase', 'u17', attrs as never);
            expect(addMetric).not.toHaveBeenCalled();
        });

        test('rule matching writes no evaluation analytics or metering', () => {
            makeRuleFeature().track('rule_purchase', 'u1', ATTRS);
            expect(addMetric).not.toHaveBeenCalled();
            expect(addMetering).not.toHaveBeenCalled();
        });
    });

    describe('FeatureSegmentRule.getMetricMap', () => {
        test('returns the metric map when present and an empty map when absent', () => {
            const base = { rules: [], value: 1, order: 1 };
            expect(new FeatureSegmentRule({ ...base, metric_map: { e: [{ id: 'm', type: 'count' }] } }).getMetricMap())
                .toEqual({ e: [{ id: 'm', type: 'count' }] });
            expect(new FeatureSegmentRule(base).getMetricMap()).toEqual({});
        });
    });
});
